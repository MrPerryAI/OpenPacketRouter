// The Studio's state and everything that changes it: one small external store (no library), read in components with
// useStore(). The logic is the old app.js, unchanged in behaviour: load a spec, run it on the engine (sim.js), play the
// frames, edit the topology, drive the console. State field names match the old `S` so tests can read window.studio.S.
import {useSyncExternalStore} from "react";
import {validateSpec, validateActions} from "../../engine/src/spec.js";
import {parseData, dumpYaml} from "../../engine/src/yaml.js";
import {createSession} from "../../cli/src/index.js";
import {engineBackend} from "../../cli/src/backends/engine.js";
import {simulate, analyse} from "./sim.js";
import {autoLayout} from "./layout.js";
import * as ed from "./editor.js";
import {EXAMPLES} from "./examples.js";
import {renderGuide} from "./guide.js";
import {validatedAgainst} from "./validated.js";
import {cableInfo, linkCable, portChoices} from "./cables.js";
import {portsOf} from "./ports.js";

let state = {hidden: new Set(), sessions: new Map(), console: null, focusTick: 0, tick: 0, spec: null, actions: [], name: "", cut: new Set(), sim: null, an: null, pos: {},
  step: -1, playing: false, speedExp: 0, speed: 1, selected: null, errors: [], tool: "select", pending: null, cableType: "auto", picker: null, serialAsk: null, selCable: null, cableMsg: "", examples: [], labValue: "", guide: null, badge: [],
  shareMsg: "", hasAutosave: false, ready: false,
  models: {switch: "S24", router: "R2", host: "PC", server: "SERVER"},   // the hardware model the palette gives a new device of each kind ("" = generic: ports appear as you cable)
  ...simInit()};   // simulation mode: mode, simMs, inspect
const listeners = new Set();
export const getState = () => state;
export function set(patch) { state = {...state, ...patch}; for (const l of [...listeners]) l(); }
const subscribe = l => { listeners.add(l); return () => listeners.delete(l); };
export const useStore = () => useSyncExternalStore(subscribe, getState);
const touch = () => set({tick: state.tick + 1});
const node = name => state.spec && state.spec.nodes.find(n => n.name === name);

// ---------------------------------------------------------------- derived values (pure, shared with the components)

/** The device tables at the current frame, or at rest when no frame is selected. */
export function currentState(S = state) {
  if (!S.sim) return null;
  if (S.step >= 0 && S.sim.steps[S.step]) return S.sim.steps[S.step].state;
  return S.an ? S.an.devices : null;
}

export function portState(S, sw, port) {
  const n = S.spec.nodes.find(x => x.name === sw);
  if (n && n.blocked && n.blocked.includes(port)) return "blocked";
  const st = currentState(S), d = st && st[sw];
  if (d && d.stp && d.stp.ports[port]) return d.stp.ports[port].state;
  return S.an ? S.an.ports[`${sw}:${port}`] || "forwarding" : "forwarding";
}

export const shown = (S, st) => !S.hidden.has(st.kind);

/** The nearest frame after (dir 1) or before (dir -1) the current one whose protocol is not filtered out; -1 / null at the ends. */
export function nextShown(dir) {
  const steps = state.sim.steps;
  for (let i = state.step + dir; i >= 0 && i < steps.length; i += dir) if (shown(state, steps[i])) return i;
  return dir < 0 ? -1 : null;
}

// ---------------------------------------------------------------- loading

async function fetchJson(url) { const r = await fetch(url); if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`); return r.json(); }
const dataBase = () => new URL("examples/", document.baseURI);   // examples/ and docs/labs/ sit next to index.html (see vite.config.js)

/** The example list: examples/index.json when it exists, else the built-in list. */
async function exampleList() {
  try {
    const idx = await fetchJson(new URL("index.json", dataBase()));
    if (Array.isArray(idx.labs)) return idx.labs.map(l => ({id: l.id, title: l.name || l.id,
      spec: new URL(l.spec, dataBase()).href, actions: l.actions && new URL(l.actions, dataBase()).href}));
  } catch { /* not there yet */ }
  return EXAMPLES.map(e => ({...e, spec: new URL(`${e.id}/spec.json`, dataBase()).href, actions: new URL(`${e.id}/actions.json`, dataBase()).href}));
}

async function loadExample(ex) {
  const spec = await fetchJson(ex.spec);
  const actions = ex.actions ? await fetchJson(ex.actions).catch(() => []) : [];
  load(spec, actions, ex.id);
  await showGuide(ex, spec);
}

/** The lab's student guide in the side panel: the full guide docs/labs/<id>.md when there is one, else the README next to
 *  spec.json; hidden when there is neither. */
async function showGuide(ex, spec) {
  set({guide: null, badge: validatedAgainst(spec)});
  try {
    const urls = [new URL(`../docs/labs/${ex.id}.md`, dataBase()), new URL("README.md", new URL(ex.spec, document.baseURI))];
    let text = null;
    for (const u of urls) { const r = await fetch(u).catch(() => null); if (r && r.ok && !/^text\/html/.test(r.headers.get("content-type") || "")) { text = await r.text(); break; } }
    if (text === null) return;
    const names = spec.nodes.map(n => n.name), first = (spec.nodes.find(n => n.kind === "router") || spec.nodes.find(n => n.kind !== "switch") || {}).name || null;
    set({guide: renderGuide(text, names, first)});
  } catch { /* no guide: nothing to show */ }
}

export const showErrors = list => set({errors: list});

let loading = false;
/** Show a spec. Problems with the spec or the actions are listed instead of thrown. */
export function load(spec, actions = [], name = "") {
  stop();
  const v = validateSpec(spec);
  const errs = v.errors.map(e => `spec ${e.path}: ${e.message}`);
  if (v.ok) for (const e of validateActions(actions, spec).errors) errs.push(`actions ${e.path}: ${e.message}`);
  showErrors(errs.concat(v.warnings.map(w => `warning: spec ${w.path}: ${w.message}`)));
  if (!v.ok) return false;
  loading = true;
  for (const console of state.sessions.values()) disposeConsole(console);
  backend.resetManagement();
  set({spec, actions: errs.length ? [] : actions, name, cut: new Set(), selected: null, selCable: null, pending: null, picker: null, serialAsk: null, cableMsg: "", sessions: new Map(), console: null, guide: null, badge: validatedAgainst(spec),
    pos: savedLayout(spec) || autoLayout(spec)});   // a guide belongs to the example it came with; loadExample shows it again
  rerun(); loading = false;
  return true;
}

// ---------------------------------------------------------------- save, export, autosave

const AUTOSAVE = "studio-autosave";
/** Remember the network in this browser after every change (not after a plain load). Storage may be full or off: never throw. */
function autosave() {
  try { localStorage.setItem(AUTOSAVE, JSON.stringify({spec: backend.exportSpec(), actions: state.actions, name: state.name, pos: state.pos})); set({hasAutosave: !!readAutosave()}); } catch { /* ignore */ }
}
function readAutosave() {
  try { const a = JSON.parse(localStorage.getItem(AUTOSAVE)); return a && a.spec && Array.isArray(a.spec.nodes) ? a : null; } catch { return null; }
}
export function restoreAutosave() {
  const a = readAutosave(); if (!a) return false;
  if (!load(a.spec, a.actions || [], a.name || "")) return false;
  if (a.pos && a.spec.nodes.every(n => a.pos[n.name])) set({pos: a.pos});
  set({labValue: ""}); return true;
}

const layoutKey = spec => "studio-layout:" + (spec.name || "") + ":" + spec.nodes.map(n => n.name).join(",");
function savedLayout(spec) {
  try { const p = JSON.parse(localStorage.getItem(layoutKey(spec)));
    return p && spec.nodes.every(n => p[n.name]) ? p : null; } catch { return null; }
}
export const saveLayout = () => { try { localStorage.setItem(layoutKey(state.spec), JSON.stringify(state.pos)); } catch { /* ignore */ } };

// ---------------------------------------------------------------- share link: the network and its actions in the URL hash (no server)

const SHARE_PREFIX = "#share=", SHARE_MAX = 32000;   // characters of link; longer links are refused with a message
const b64url = bytes => btoa(Array.from({length: Math.ceil(bytes.length / 8192)}, (_, i) => String.fromCharCode(...bytes.subarray(i * 8192, (i + 1) * 8192))).join("")).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = t => Uint8Array.from(atob(t.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
async function pipe(bytes, stream) { return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer()); }
/** The hash that restores this network: deflated JSON of the spec, actions and map positions. */
export async function shareHash() {
  const raw = new TextEncoder().encode(JSON.stringify({v: 1, spec: backend.exportSpec(), actions: state.actions, name: state.name, pos: state.pos}));
  return SHARE_PREFIX + b64url(await pipe(raw, new CompressionStream("deflate-raw")));
}
/** Load what a share hash holds. Returns false (and shows why) when it is not a valid share link. */
export async function loadShareHash(hash) {
  try {
    const a = JSON.parse(new TextDecoder().decode(await pipe(unb64url(hash.slice(SHARE_PREFIX.length)), new DecompressionStream("deflate-raw"))));
    if (!a || !a.spec || !Array.isArray(a.spec.nodes)) throw new Error("no network in it");
    const ok = load(a.spec, Array.isArray(a.actions) ? a.actions : [], a.name || "shared");
    if (ok && a.pos && a.spec.nodes.every(n => a.pos[n.name])) set({pos: a.pos});
    set({labValue: ""}); return ok;
  } catch (e) { showErrors([`The share link could not be opened: ${e.message || e}`]); return false; }
}
export async function shareLink() {
  if (!state.spec) return;
  let link; try { link = location.href.split("#")[0] + await shareHash(); } catch (e) { set({shareMsg: `The link could not be made: ${e.message || e}`}); return; }
  if (link.length > SHARE_MAX) { set({shareMsg: `This network is too large for a link (${link.length} characters, the limit is ${SHARE_MAX}). Use Save spec and send the file.`}); return; }
  history.replaceState(null, "", link.slice(link.indexOf("#")));
  try { await navigator.clipboard.writeText(link); set({shareMsg: "Link copied."}); } catch { set({shareMsg: "Copy the link from the address bar."}); }
}

/** The spec as the JSON a file would hold (two-space indent, trailing newline). */
export const specJson = () => JSON.stringify(backend.exportSpec(), null, 2) + "\n";
function download(filename, text, type = "application/json") {
  const url = URL.createObjectURL(new Blob([text], {type}));
  const a = document.createElement("a"); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const fileBase = () => ((state.spec && state.spec.name) || state.name || "network").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "network";
export const saveSpec = () => state.spec && download(`${fileBase()}.spec.json`, specJson());
export const saveYaml = () => state.spec && download(`${fileBase()}.spec.yaml`, dumpYaml(backend.exportSpec()), "text/yaml");
export const saveActions = () => state.spec && download(`${fileBase()}.actions.json`, JSON.stringify(state.actions, null, 2) + "\n");

const readFile = f => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsText(f); });
export async function openSpecFile(file) {
  try { const spec = parseData(await readFile(file), file.name); set({labValue: ""}); load(spec, [], file.name); }
  catch (err) { showErrors([`${file.name}: ${err.message}`]); }
}
export async function openActionsFile(file) {
  try { const a = parseData(await readFile(file), file.name); if (state.spec) { const vs = validateActions(a, state.spec);
    if (!vs.ok) showErrors(vs.errors.map(x => `actions ${x.path}: ${x.message}`)); else { showErrors([]); set({actions: a}); rerun(); } } }
  catch (err) { showErrors([`${file.name}: ${err.message}`]); }
}
export const chooseLab = i => { const ex = state.examples[+i]; if (!ex) return; set({labValue: String(i)}); loadExample(ex).catch(e => showErrors([String(e)])); };

// ---------------------------------------------------------------- running the engine

/** Run the engine again (after loading, or when a cable is cut or restored). */
export function rerun() {
  stop();
  const cut = [...state.cut];
  let an = null, sim;
  try {
    an = analyse(state.spec, {cut});
    sim = simulate(state.spec, state.actions, {cut});
  } catch (e) { showErrors([String(e.message || e)]); sim = {actions: [], steps: [], routes: {}, final: {}}; }
  set({an, sim, step: -1, inspect: null});
  if (!loading) autosave();
}

export function toggleCut(i) {
  const cut = new Set(state.cut); if (cut.has(i)) cut.delete(i); else cut.add(i);
  set({cut}); rerun();
}

/** Arm a one-time loss before the first TCP action: the Nth data segment leaving `cable` is lost on arrival. */
export function addLoss(cable, nText) {
  const n = parseInt(nText, 10);
  if (!cable) return showErrors(["Cable the network first: there is no cable end to lose a segment on."]);
  if (!(n >= 1 && n <= 999)) return showErrors(["Data segment is a whole number from 1 to 999."]);
  const acts = state.actions.filter(a => !(a.do === "dropOnce" && a.cable === cable));
  const at = acts.findIndex(a => a.do === "tcp");
  acts.splice(at < 0 ? acts.length : at, 0, {do: "dropOnce", cable, dataSegment: n});
  set({actions: acts}); showErrors([]); rerun();
}

// ---------------------------------------------------------------- playback

export function goto(k) {
  const n = state.sim.steps.length;
  set({step: Math.max(-1, Math.min(n - 1, k))});
}
export function setFilter(kind, on) {
  const hidden = new Set(state.hidden); if (on) hidden.delete(kind); else hidden.add(kind);
  set({hidden});
  const st = state.sim.steps[state.step];
  if (state.step >= 0 && st && !shown(state, st)) { stop(); goto(nextShown(-1)); }
}
export const setSpeed = exp => set({speedExp: +exp, speed: 2 ** +exp});
const interval = () => state.mode === "sim" ? state.simMs : 900 / state.speed;   // Simulation mode steps at its own interval
let timer = null;
export function play() {
  if (!state.sim.steps.length) return;
  if (nextShown(1) === null) goto(-1);
  set({playing: true});
  const tick = () => { if (!state.playing) return; const nx = nextShown(1); if (nx === null) return stop(); goto(nx); timer = setTimeout(tick, interval()); };
  tick();
}
export function stop() { clearTimeout(timer); if (state.playing) set({playing: false}); }
export const togglePlay = () => state.playing ? stop() : play();
export const stepForward = () => { stop(); const n = nextShown(1); if (n !== null) goto(n); };
export const stepBack = () => { stop(); goto(nextShown(-1)); };
export const toStart = () => { stop(); goto(-1); };
export const playbackInterval = interval;

// ---------------------------------------------------------------- selection, dragging, editing

export function select(name) { set({selected: state.selected === name ? null : name, selCable: null}); }
export const clearSelection = () => set({selected: null});

export function moveNode(name, p, save = true) {
  set({pos: {...state.pos, [name]: p}}); if (save) saveLayout();
}

/** Apply an edited spec if the spec validator accepts it; otherwise show why and change nothing. Actions that no longer fit are dropped. */
export function edit(spec, actions = state.actions, keepSessions = false, cut) {
  const v = validateSpec(spec);
  if (!v.ok) { showErrors(v.errors.map(e => `spec ${e.path}: ${e.message}`)); return false; }
  const kept = actions.filter(a => validateActions([a], spec).ok), dropped = actions.length - kept.length;
  showErrors(v.warnings.map(w => `warning: spec ${w.path}: ${w.message}`).concat(dropped ? [`${dropped} action(s) no longer fit this network and were removed`] : []));
  const pos = {}; for (const n of spec.nodes) pos[n.name] = state.pos[n.name] || freeSpot();
  if (!keepSessions) for (const console of state.sessions.values()) disposeConsole(console);
  const old = state.spec, sel = state.selCable;
  set({pos, spec, actions: kept, cut: cut || remapCut(old, spec, state.cut), pending: null, picker: null, serialAsk: null, selCable: remapSel(old, spec, sel), selected: spec.nodes.some(n => n.name === state.selected) ? state.selected : null,
    ...(keepSessions ? {} : {sessions: new Map(), console: null})});
  saveLayout();
  rerun(); return true;
}

/** Unplugged cables stay unplugged across an edit: match them to the new spec by their two ends (a rename passes its own set). */
function remapCut(oldSpec, spec, cut) {
  const key = l => `${l[0]}|${l[1]}`, at = new Map(spec.links.map((l, i) => [key(l), i])), out = new Set();
  if (oldSpec) for (const i of cut) { const l = oldSpec.links[i], j = l && at.get(key(l)); if (j !== undefined) out.add(j); }
  return out;
}
/** The selected cable keeps its selection while its place in the list moves; it is dropped when the cable is gone. */
function remapSel(oldSpec, spec, sel) {
  if (!sel || !oldSpec) return null;
  if (sel.kind === "console") { const c = (oldSpec.consoles || [])[sel.i], j = c && (spec.consoles || []).findIndex(x => x[0] === c[0] && x[1] === c[1]); return j >= 0 ? {kind: "console", i: j} : null; }
  const l = oldSpec.links[sel.i], j = l ? spec.links.findIndex(x => x[0] === l[0] && x[1] === l[1]) : -1;
  return j >= 0 ? {kind: "link", i: j} : null;
}

function freeSpot() {
  for (let r = 0; r < 20; r++) for (let a = 0; a < 12; a++) {
    const x = 450 + r * 40 * Math.cos(a * Math.PI / 6), y = 280 + r * 25 * Math.sin(a * Math.PI / 6);
    if (x > 60 && x < 840 && y > 50 && y < 510 && !Object.values(state.pos).some(p => Math.hypot(p.x - x, p.y - y) < 90)) return {x: Math.round(x), y: Math.round(y)};
  }
  return {x: 450, y: 280};
}

/** Choose the model the palette gives new devices of a kind ("S24", "R2" ...; "" for a generic device whose ports appear as it is cabled). */
export const setDeviceModel = (kind, model) => set({models: {...state.models, [kind]: model}});

export function addDevice(kind, model = state.models[kind]) {
  const name = ed.freeName(state.spec, kind, model || undefined), oldPos = state.pos;
  set({pos: {...state.pos, [name]: freeSpot()}});
  if (edit(ed.addNode(state.spec, kind, name, model || undefined), state.actions, true)) { set({selected: name}); return name; }
  set({pos: oldPos}); return null;
}

export function deleteLink(i) { edit(ed.removeLink(state.spec, i)); }
export function deleteConsole(i) { edit(ed.removeConsole(state.spec, i)); }

// ---------------------------------------------------------------- cable mode: palette, port picker, rubber band, cable selection
// A cable is only ever made, changed or removed by an explicit choice: a click on a device in cable mode opens its port picker,
// a click on a cable selects it. Nothing here moves another cable or changes a port the user did not pick.

const say = cableMsg => set({cableMsg});
const reset = () => ({pending: null, picker: null, serialAsk: null, cableMsg: ""});

/** The palette: pick a cable type and enter cable mode (Esc leaves it). */
export function chooseCable(type) { set({tool: "cable", cableType: cableInfo(type).id, selCable: null, ...reset()}); }
export const cancelCable = () => set({tool: "select", ...reset()});
export const setTool = t => set({tool: t, ...reset(), ...(t === "delete" ? {selCable: null} : {})});
export const closePicker = () => set({picker: null, serialAsk: null});
/** Escape, one layer at a time: an open picker or serial question, then cable mode, then a selected cable. True when it did something. */
export function escape() {
  if (state.picker || state.serialAsk) { closePicker(); return true; }
  if (state.tool === "cable") { cancelCable(); return true; }
  if (state.selCable) { set({selCable: null}); return true; }
  return false;
}

export function deleteNode(name) { const r = ed.removeNode(state.spec, name, state.actions); edit(r.spec, r.actions); }

/** A click (or Enter) on a device with the Delete or Cable tool. `anchor` is the device's box on screen: where the picker opens. */
export function toolClick(name, anchor) {
  if (state.tool === "delete") return deleteNode(name);
  if (state.tool !== "cable") return;
  const t = state.cableType, p = state.pending;
  set({picker: null, serialAsk: null});
  if (p && p.node === name) return say("Pick a different device for the other end.");
  if (t === "auto" || t === "console") {
    if (!p) return set({pending: {node: name}, cableMsg: ""});
    return t === "auto" ? connect({node: p.node}, {node: name}, {}) : connectConsole(p.node, name);
  }
  set({picker: {node: name, end: p ? 2 : 1, anchor}, cableMsg: ""});
}

/** A row of the port picker: the first pick starts the cable (the rubber band follows the mouse), the second one makes it. */
export function pickPort(port) {
  const pk = state.picker; if (!pk) return;
  const c = portChoices(state.spec, pk.node, state.cableType), isAdd = !!c.add && c.add.name === port, row = isAdd ? null : c.rows.find(r => r.name === port);
  if (isAdd ? false : !row || row.disabled) return;
  const end = {node: pk.node, port}, a = state.pending;
  if (!a) return set({pending: end, picker: null, cableMsg: ""});
  if (state.cableType === "serial") return set({picker: null, serialAsk: {a, b: end, anchor: pk.anchor}});
  connect(a, end, {cable: state.cableType});
}

/** The serial question: which end is DCE, and a clock rate when that end has none. */
export function confirmSerial(dce, clock) {
  const q = state.serialAsk; if (!q) return;
  const d = dce === "b" ? q.b : q.a, n = node(d.node), has = n.clockRate && n.clockRate[d.port], rate = has ? undefined : Number(clock);
  if (!has && !(Number.isInteger(rate) && rate > 0)) return say("Clock rate is a whole number of bits per second, like 64000.");
  connect(q.a, q.b, {cable: "serial", dce: `${d.node}:${d.port}`, clockRate: rate});
}

/** Make the link. Ports left out (Auto) are the next free ones. Stays in cable mode, ready for the next cable. */
function connect(a, b, opts) {
  try {
    const spec = ed.addLink(state.spec, a.node, b.node, a.port, b.port, opts);
    if (!edit(spec)) return set(reset());
    const l = state.spec.links[state.spec.links.length - 1], c = linkCable(l);
    set({cableMsg: `Connected ${l[0]} to ${l[1]}` + (c !== "auto" ? ` (${cableInfo(c).label.toLowerCase()})` : "") + ". Pick the next device, or press Esc."});
  } catch (e) { showErrors([e.message]); set(reset()); }
}
function connectConsole(a, b) {
  try {
    if (!edit(ed.addConsole(state.spec, a, b))) return set(reset());
    const c = state.spec.consoles[state.spec.consoles.length - 1];
    set({cableMsg: `Console cable from ${c[0]} to ${c[1]}. Open ${c[0]}'s Desktop and choose Terminal.`});
  } catch (e) { showErrors([e.message]); set(reset()); }
}

export const selectCable = sel => set({selCable: sel, selected: null});
export const clearCable = () => state.selCable && set({selCable: null});
/** Change the type of one cable (its ports stay). Serial makes its first end the DCE (a clock rate of 64000 if it has none). */
export function changeCable(i, type) {
  try { edit(ed.setCable(state.spec, i, type, {clockRate: 64000}), state.actions, true); } catch (e) { showErrors([e.message]); }
}

export function toolHint(S) {
  if (S.tool === "delete") return "Click a cable or a device to delete it";
  if (S.tool !== "cable") return S.cableMsg || "";
  const t = cableInfo(S.cableType).label, p = S.pending;
  if (S.serialAsk) return "Serial cable: choose which end is the DCE";
  if (S.picker) return `${t}: choose a port on ${S.picker.node}`;
  if (p) return `${t} from ${p.port ? `${p.node}:${p.port}` : p.node}: click the other device (Esc cancels)`;
  return S.cableMsg || (S.cableType === "auto" ? "Auto: click the first device (Esc cancels)" : S.cableType === "console" ? "Console: click a PC, then a router or switch (Esc cancels)" : `${t}: click a device, then choose a port (Esc cancels)`);
}

/** The device edit form: one field changed. Returns false when the validator (or the edit itself) refused it, so the form can reset. */
export function editField(n, field, value, key) {
  try {
    if (field === "name") {
      const name = value.trim(), r = ed.renameNode(state.spec, n.name, name, state.actions);
      set({pos: {...state.pos, [name]: state.pos[n.name]}, selected: name});
      if (!edit(r.spec, r.actions, false, state.cut)) { set({selected: n.name}); return false; }
      return true;
    }
    if (field === "addr") return edit(ed.setAddress(state.spec, n.name, key, value), state.actions, true);
    if (field === "gw") return edit(ed.setGateway(state.spec, n.name, value), state.actions, true);
    if (field === "vlan") return edit(ed.setVlan(state.spec, n.name, key, value), state.actions, true);
  } catch (e) { showErrors([e.message]); return false; }
  return false;
}

// ---------------------------------------------------------------- console: the project's CLI (cli/) on the engine backend

/** Studio's tables at the current frame, in the shape cli/ show commands read (see stateOf in cli/src/backends/engine.js). */
function cliState(dev) {
  const S = state, d = (currentState() || {})[dev] || {}, nd = node(dev);
  if (!nd) return {};
  const status = port => { const i = S.spec.links.findIndex(l => l[0] === `${dev}:${port}` || l[1] === `${dev}:${port}`);
    return i < 0 ? "down" : S.cut.has(i) ? "admin-down" : "up"; };
  // media, rated speed and the wrong-cable reason of every port (ports.js: the same rows the front panel shows)
  const rows = new Map(portsOf(nd, S.spec, {cut: S.cut}).map(r => [r.name, r]));
  const extra = p => { const r = rows.get(p); return r ? {media: r.media, ...(r.speed ? {speed: r.speed} : {}), ...(r.reason && r.fault ? {reason: r.reason} : {})} : {}; };
  if (nd.kind === "switch") {
    // a hardware model has all its ports, cabled or not (they show as notconnect); a generic switch only the cabled ones
    const ports = [...rows.keys()];
    return {interfaces: ports.map(p => ({name: p, status: (nd.blocked || []).includes(p) ? "admin-down" : rows.get(p)?.fault ? "down" : status(p), ...extra(p)})),
      mac: (d.mac || []).map(m => ({vlan: m.vlan || 1, mac: m.mac, port: m.port})), stp: d.stp || null, portSecurity: d.secure || []};
  }
  return {
    interfaces: (d.ifaces || []).map(i => ({name: i.name, address: /^\d/.test(i.ip) ? i.ip : null, dhcp: nd.ifaces?.[i.name] === "dhcp", mac: i.mac, status: rows.get(i.name)?.fault ? "down" : status(i.name), ...extra(i.name)})),
    routes: ((S.sim.routes || {})[dev] || []).map(r => r.via === "connected" ? {prefix: r.dst, protocol: "connected", interface: r.iface}
      : {prefix: r.dst, protocol: "static", nextHop: r.via, interface: r.iface === "?" ? null : r.iface}),
    arp: (d.arp || []).map(a => ({ip: a.ip, mac: a.mac, interface: a.iface})),
    leases: d.leases || [],
  };
}

/** The CLI's `hostname` renames a node and its link ends but knows nothing of console cables, so the CLI is handed the spec without them
 *  (spec() below) and setSpec puts them back, following any rename. (A serial link's `dce` is not handled: the CLI refuses to rename the DCE
 *  router, with its own message, and nothing changes. Fixing that needs the CLI to carry `dce` along.) */
function followRenames(old, spec) {
  if (!old || !old.consoles) return spec;
  const map = new Map(); if (old.nodes.length === spec.nodes.length) old.nodes.forEach((n, i) => { if (n.name !== spec.nodes[i].name) map.set(n.name, spec.nodes[i].name); });
  return {...spec, consoles: old.consoles.map(c => c.map(x => map.get(x) || x))};
}
const withoutConsoles = spec => { if (!spec || !spec.consoles) return spec; const {consoles, ...rest} = spec; return rest; };   // eslint-disable-line no-unused-vars

const backend = engineBackend({
  spec: () => withoutConsoles(state.spec),
  /** Keep a changed spec if it is still valid; returns the problems otherwise. Devices keep their place (also when renamed). */
  setSpec(spec) {
    spec = followRenames(state.spec, spec);
    const v = validateSpec(spec); if (!v.ok) return v.errors.map(e => `${e.path}: ${e.message}`);
    const pos = {}; spec.nodes.forEach((n, i) => { pos[n.name] = state.pos[state.spec.nodes[i]?.name] || state.pos[n.name] || {x: 450, y: 280}; });
    let selected = state.selected;
    if (selected) { const i = state.spec.nodes.findIndex(n => n.name === selected); if (i >= 0) selected = spec.nodes[i].name; }
    set({pos, spec, selected}); return [];
  },
  get cut() { return state.cut; }, setCut(c) { set({cut: new Set(c)}); },
  onRename(old, name) {
    if (state.sessions.has(old)) {
      const session = state.sessions.get(old);
      state.sessions.delete(old);
      state.sessions.set(name, session);
    }
    set({console: state.console === old ? name : state.console,
      actions: state.actions.map(a => a.src === old ? {...a, src: name} : a)});
  },
  onReload(name) {
    set({actions: [...state.actions, {do: "reload", src: name, current: true}]});
    rerun();
  },
  state: cliState,
  /** ping / traceroute from the console: added to the actions, so its frames play like any other. */
  run(action) {
    if (action.do === "management" && state.an?.converged) action = {...action, readyAt: state.an.converged};
    set({actions: [...state.actions, action]}); rerun();
    const a = state.sim.actions.at(-1);
    if (!a) return {ok: false, error: "simulation could not run"};
    if (a.last >= a.first) goto(a.first);
    return a.result;
  },
});

// === device windows ===
let nextWindowId = 0;
state.deviceWindows = [];
/** Open (or raise) a device window. `tab` picks the tab to show ("CLI", "Desktop", ...); a new window takes the first free cascade slot. */
export function openDeviceWindow(name, tab) {
  if (!node(name)) return;
  const windows = state.deviceWindows;
  const existing = windows.find(w => w.name === name);
  if (existing && windows.at(-1) === existing && !tab) return;
  let slot = 0; if (!existing) while (windows.some(w => w.slot === slot)) slot++;
  const w = existing ? (tab ? {...existing, tab, req: (existing.req || 0) + 1} : existing) : {id: ++nextWindowId, name, slot, tab, req: 0};
  set({deviceWindows: [...windows.filter(x => x !== existing), w]});
}
/** The map's double-click: routers and switches open on their CLI tab, hosts and servers on the Desktop tab. */
export function openDeviceDefault(name) {
  const n = node(name); if (!n) return;
  set({selected: name});
  openDeviceWindow(name, n.kind === "router" || n.kind === "switch" ? "CLI" : "Desktop");
}
export function closeDeviceWindow(name) {
  set({deviceWindows: state.deviceWindows.filter(w => w.name !== name)});
}
// A load starts a new workspace. CLI hostname changes preserve node order.
let previousSpec = state.spec;
subscribe(() => {
  if (state.spec === previousSpec) return;
  const old = previousSpec;
  previousSpec = state.spec;
  if (!state.deviceWindows.length) return;
  const windows = loading ? [] : state.deviceWindows.flatMap(w => {
    if (node(w.name)) return [w];
    const i = old.nodes.findIndex(n => n.name === w.name);
    return old.nodes.length === state.spec.nodes.length && i >= 0 ? [{...w, name: state.spec.nodes[i].name}] : [];
  });
  set({deviceWindows: windows});
});
export const deviceCli = name => createSession(backend, name);
export const runDeviceAction = (name, action) => backend.run(name, action);
export function configureDevice(name, commands) {
  const cli = deviceCli(name), sent = [];
  try {
    for (const line of ["enable", "configure terminal", ...commands, "end"]) {
      if (cli.authenticating) return {sent, error: "Sign in through the device console to configure this device."};
      sent.push(line);
      const r = cli.exec(line);
      if (r.changed === "spec" || r.changed === "cut") rerun();
      if (/^%/m.test(r.output)) return {sent, error: r.output};
    }
    return {sent, error: ""};
  } finally { cli.close(); }
}
function disposeConsole(c) {
  c.cli.close();
  clearTimeout(c.idleTimer);
  clearTimeout(c.lookupTimer);
}
function armConsoleIdle(c) {
  clearTimeout(c.idleTimer);
  if (!Number.isFinite(c.cli.idleRemaining)) return;
  c.idleTimer = setTimeout(() => {
    const redraw = c.cli.loggingSynchronous, notice = c.cli.expire();
    if (notice) {
      c.log += `${redraw ? "\n" : ""}${notice}\n`;
      c.at = c.cli.history.length;
      touch();
    }
    armConsoleIdle(c);
  }, Math.min(0x7fffffff, Math.max(0, c.cli.idleRemaining)));
}
function greet(c) { if (c.cli.greeting) c.log += c.cli.greeting + "\n"; }
export function windowConsole(name) {
  if (!state.sessions.has(name)) {
    const c = {cli: deviceCli(name), log: `${name} console: the OpenPacketRouter CLI. Type ? for help, Tab to complete, | json after a show command. Drag the title bar to move this window.\n\n`, at: 0};
    greet(c);
    state.sessions.set(name, c);
    armConsoleIdle(c);
  }
  return state.sessions.get(name);
}
export function openConsole(name) {
  windowConsole(name);
  set({selected: name, console: name, focusTick: state.focusTick + 1});
}
export const closeConsole = () => set({console: null});
export function switchTab(name) { set({console: name, focusTick: state.focusTick + 1}); }
/** Close one console tab (its history goes with it); the window closes with the last tab. */
export function closeTab(name) {
  const names = [...state.sessions.keys()], i = names.indexOf(name);
  const c = state.sessions.get(name);
  if (c) disposeConsole(c);
  state.sessions.delete(name);
  if (state.console !== name) return touch();
  const next = [...state.sessions.keys()][Math.min(i, state.sessions.size - 1)];
  if (next) switchTab(next); else closeConsole();
}
export const consoleSession = () => state.sessions.get(state.console);

/** Enter on a console line: run it, log it, and re-run the network when it changed the spec or a cable. */
export function consoleEnter(line, name = state.console) {
  const c = state.sessions.get(name); if (!c) return;
  if (c.lookupTimer) return;
  if (c.cli.closed) {
    c.cli = deviceCli(name);
    greet(c); armConsoleIdle(c); touch();
    return;
  }
  c.log += `${c.cli.prompt()}${c.cli.hiddenInput ? "" : line}\n`;
  const r = c.cli.exec(line);
  c.at = c.cli.history.length;
  if (r.delayMs) {
    c.lookupTimer = setTimeout(() => {
      c.lookupTimer = null; c.log += r.output + "\n"; touch();
    }, r.delayMs);
  } else if (r.output) c.log += r.output + "\n";
  if (r.changed === "spec" || r.changed === "cut") rerun();
  if (c.cli.closed && r.output === "Session closed.") { closeTab(c.cli.rootDevice); return; }
  for (const entry of state.sessions.values()) armConsoleIdle(entry);
  touch();
}
/** Tab: the completed line (lists the options in the log when there are several). */
export function consoleComplete(value, name = state.console) {
  const c = state.sessions.get(name); if (!c || c.cli.authenticating) return value;
  const r = c.cli.complete(value);
  if (r.options.length > 1 && r.line === value) { c.log += `${c.cli.prompt()}${value}\n${r.options.join("  ")}\n`; touch(); }
  return r.line;
}
export function consoleHelp(value, name = state.console) {
  const c = state.sessions.get(name); if (!c || c.cli.authenticating || c.cli.closed) return;
  c.log += `${c.cli.prompt()}${value}?\n${c.cli.help(value + "?")}\n`; touch();
}
/** ↑ / ↓: the history entry to show. */
export function consoleHistory(dir, name = state.console) {
  const c = state.sessions.get(name); if (!c || c.cli.authenticating) return "";
  const history = c.cli.history;
  c.at = Math.max(0, Math.min(history.length, c.at + dir)); return history[c.at] ?? "";
}
// === end device windows ===
/** Type a guide command into a device's console tab and press Enter. */
export function runInConsole(device, cmd) {
  if (!state.spec || !state.spec.nodes.some(n => n.name === device)) return false;
  openConsole(device); consoleEnter(cmd); return true;
}

// === simulation mode (store) =================================================================================================
// Mode ("realtime" | "sim") and the Simulation step interval persist in localStorage. Stepping and auto-play already skip
// filtered-out protocols (nextShown), and `hidden` stays the one filter state shared with the map and the Show checkboxes.
function simInit() {
  let mode = "realtime", simMs = 800;
  try { if (localStorage.getItem("studio-mode") === "sim") mode = "sim"; const m = +localStorage.getItem("studio-sim-ms"); if (m >= 100 && m <= 3000) simMs = m; } catch { /* storage may be blocked */ }
  return {mode, simMs, inspect: null};
}
const remember = (k, v) => { try { localStorage.setItem(k, String(v)); } catch { /* ignore */ } };
export function setMode(mode) { if (mode !== "sim" && mode !== "realtime") return; stop(); remember("studio-mode", mode); set({mode}); }
export function setSimInterval(ms) { const v = Math.max(100, Math.min(3000, +ms || 800)); remember("studio-sim-ms", v); set({simMs: v}); }
/** "Inspect PDU" in the Simulation panel: the same inspector as a click on an envelope (state.inspect is {pin} or null, see openInspector). */
export const inspectStep = i => i === null || i === undefined ? closeInspector() : openInspector(i);
/** Show every protocol (on) or none (off): the same `hidden` set the Show checkboxes edit. */
export function setAllFilters(on) {
  const hidden = on ? new Set() : new Set(state.sim ? state.sim.steps.map(st => st.kind) : []);
  set({hidden});
  const st = state.sim && state.sim.steps[state.step];
  if (state.step >= 0 && st && !shown(state, st)) { stop(); goto(nextShown(-1)); }
}
/** Jump to the next (dir 1) or previous (dir -1) frame of one protocol; a hidden protocol is shown again first. Returns false when there is none. */
export function jumpToKind(kind, dir = 1) {
  if (!state.sim) return false;
  stop();
  const steps = state.sim.steps;
  for (let i = state.step + dir; i >= 0 && i < steps.length; i += dir) if (steps[i].kind === kind) {
    if (state.hidden.has(kind)) { const hidden = new Set(state.hidden); hidden.delete(kind); set({hidden}); }
    goto(i); return true;
  }
  return false;
}
// === end simulation mode (store) =============================================================================================

// ---------------------------------------------------------------- start

export async function init() {
  const list = await exampleList();
  const want = new URLSearchParams(location.search).get("lab");
  const i = Math.max(0, list.findIndex(e => e.id === want));
  set({examples: list, labValue: String(i), hasAutosave: !!readAutosave()});
  if (location.hash.startsWith(SHARE_PREFIX)) await loadShareHash(location.hash); else await loadExample(list[i]);
  set({ready: true});
}

/** The page's test and scripting seam: window.studio. `S` always reads the current state; assigning to it patches the state. */
export const api = {
  S: new Proxy({}, {get: (_, k) => state[k], set: (_, k, v) => { set({[k]: v}); return true; }, has: (_, k) => k in state, ownKeys: () => Object.keys(state), getOwnPropertyDescriptor: (_, k) => ({value: state[k], enumerable: true, configurable: true})}),
  dumpYaml, edit, addDevice, setDeviceModel, setTool, restoreAutosave, shareHash, loadShareHash, specJson, closeTab, load, rerun, goto, play, stop, setMode, inspectStep, jumpToKind, setAllFilters, setSimInterval, select, toggleCut, chooseCable, cancelCable, toolClick, pickPort, selectCable, changeCable, deleteLink, deleteConsole, openConsole, runInConsole, openDeviceWindow, closeDeviceWindow, openDeviceDefault,
};

// === map visuals === (PDU inspector state: `inspect` is null when closed, else {pin}: pin is a step index, or null to follow playback)
export const openInspector = pin => set({inspect: {pin: pin === undefined || pin === state.step ? null : pin}});
export const closeInspector = () => set({inspect: null});
export const followInspector = () => set({inspect: {pin: null}});
Object.assign(api, {openInspector, closeInspector});
// === end map visuals ===
