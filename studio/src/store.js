import {hasDetail} from "../../engine/src/cable.js";
import {factoryNode, fitModule, refitSaved} from "../../engine/src/management.js";
// The Studio's state and everything that changes it: one small external store (no library), read in components with
// useStore(). The logic is the old app.js, unchanged in behaviour: load a spec, run it on the engine (sim.js), play the
// frames, edit the topology, drive the console. State field names match the old `S` so tests can read window.studio.S.
import {useSyncExternalStore} from "react";
import {validateSpec, validateActions} from "../../engine/src/spec.js";
import {pinMacs} from "../../engine/src/pinmacs.js";
import {storedMacs} from "../../engine/src/macs.js";
import {parseData, parseYaml, dumpYaml} from "../../engine/src/yaml.js";
import {startsClient} from "../../cli/src/client-lines.js";
import {linesNaming, runningConfig} from "../../cli/src/render.js";
import {addressList} from "../../engine/src/addr.js";
import {createSession} from "../../cli/src/index.js";
import {wrapText} from "../../cli/src/pager.js";
import {engineBackend, shutdownLinks} from "../../cli/src/backends/engine.js";
import {Live} from "./live/project.js";
import {actionId, sameAction} from "./live/identity.js";
import {canPause, errorWords, ftpDataFailed, FTP_DATA_FAILED} from "../../engine/src/pdu.js";
import {radioLayout, MAP_UNITS_PER_METRE} from "./wireless.js";
import {autoLayout} from "./layout.js";
import * as ed from "./editor.js";
import {newHomeRouter, applySetup, homeRouterParts, isHomeRouter, snapParts, homeRouterOfPart} from "./homeRouter.js";
import {EXAMPLES} from "./examples.js";
import {renderGuide} from "./guide.js";
import {say as announce} from "./announce.js";
import {actionSummary} from "./sim.js";
import {validatedAgainst} from "./validated.js";
import {cableInfo, linkCable, portChoices} from "./cables.js";
import {hasLoop} from "../../engine/src/storm.js";
import {isPlainBox, moduleSlots, nodeModelPorts} from "../../engine/src/models.js";
import {pcapFile, leftOut} from "../../engine/src/pcap.js";
import {lastTrap, trapText} from "../../engine/src/monitor.js";
import * as M from "../../cli/src/model.js";
import {reportDirty, reportLoaded, connectDesktop} from "./desktop.js";
import {cleanCapture, hasCapture, matchesCapture, NO_CAPTURE} from "./capture.js";
import {cleanAnnotation, cleanAnnotations, MAX_ITEMS} from "./annotations.js";

let state = {capture: {device: "", address: ""}, hidden: new Set(), sessions: new Map(), console: null, focusTick: 0, tick: 0, spec: null, actions: [], script: [], name: "", cut: new Set(), sim: null, an: null, pos: {}, shut: new Set(),
  past: [], future: [], step: -1, playing: false, speedExp: 0, speed: 1, selected: null, also: [], selWall: null, errors: [], tool: "select", placing: null, pending: null, cableType: "auto", picker: null, serialAsk: null, selCable: null, cableMsg: "", annotations: [], selNote: null, noteUndo: [], noteRedo: [], noteFocus: null, examples: [], labSections: [], labGrouping: "course", labValue: "", guide: null, badge: [],
  shareMsg: "", actionsMsg: "", projectMsg: "", captureMsg: "", dirty: false, savingProject: false,
  replacement: null, powerAsk: null, autosaves: [], undoDelete: null, deleteMsg: "", ready: false,
  models: {switch: "S2960", router: "R4331", host: "PC", server: "SERVER", hub: "HUB",
    modem: "CABLE-MODEM",
    cloud: "ISP"},   // the hardware model the palette gives a new device of each kind ("" = generic: ports appear as you cable)
  stopped: false,   // an error stopped the simulation (live/project.js fail)
  follow: false, clock: {running: false, scale: 1, lagging: false, t: 0},   // follow: the frame shown is the newest one as it happens (Realtime)
  followedTest: null, onlyTest: false,
  ...simInit()};   // simulation mode: mode, simMs, inspect
// Pointer previews change only map positions. Keep the previous snapshot for
// other panels until the next normal update (including release or a clock tick).
let panelState = state;
const listeners = new Set();
export const getState = () => state;
/** The computers whose text editor holds text that is not in a file yet, so not in the project either. */
const unsavedText = () => Array.from(globalThis.document?.querySelectorAll("[data-unsaved]") ?? [], e => e.dataset.unsaved);
if (typeof window !== "undefined") window.addEventListener("pagehide", () => keepTyping());
if (typeof window !== "undefined") window.addEventListener("beforeunload", event => {
  keepTyping();
  if (!state.dirty && !unsavedText().length) return;
  event.preventDefault();
  event.returnValue = true;
});

/** `shut` (the cables with a `shutdown` interface at one end) is read from the spec every time the spec changes: shutdown is a saved setting, not an unplugged cable. */
export function set(patch) {
  // Every change to the project goes through here, so no new port or interface is left without a stored address (load() writes its own).
  if (patch.spec && state.spec && !loading && patch.spec !== state.spec) patch = {...patch, spec: pinMacs(patch.spec, state.spec)};
  if (patch.selected || patch.selNote || patch.selCable) patch = {...patch, selWall: null};   // Delete takes what was chosen last
  if ("selected" in patch && !("also" in patch)) patch = {...patch, also: []};   // `also`: the devices selected besides `selected`
  state = {...state, ...patch}; if ("dirty" in patch) reportDirty(state.dirty); if (patch.spec) state.shut = shutdownLinks(state.spec);
  if (!patch.dragging) panelState = state;
  for (const l of [...listeners]) l();
}
const subscribe = l => { listeners.add(l); return () => listeners.delete(l); };
const getPanelState = () => panelState;
export const useStore = () => useSyncExternalStore(subscribe, getPanelState);
export const useMapStore = () => useSyncExternalStore(subscribe, getState);
const touch = () => set({tick: state.tick + 1});
const node = name => state.spec && state.spec.nodes.find(n => n.name === name);

// ---------------------------------------------------------------- derived values (pure, shared with the components)

/** The device tables at the current frame, or at rest when no frame is selected. */
export function currentState(S = state) {
  if (!S.sim) return null;
  if (S.step >= 0 && S.sim.steps[S.step] && S.sim.steps[S.step].state) return S.sim.steps[S.step].state;   // the tables as that frame left (older frames keep none: the live ones show)
  return S.an ? S.an.devices : null;
}

export function portState(S, sw, port) {
  const n = S.spec.nodes.find(x => x.name === sw);
  if (n && n.blocked && n.blocked.includes(port)) return "blocked";
  const st = currentState(S), d = st && st[sw];
  if (d && d.stp && d.stp.ports[port]) return d.stp.ports[port].state;
  return S.an ? S.an.ports[`${sw}:${port}`] || "forwarding" : "forwarding";
}

/** Realtime: the panel and the map show the frame on screen, and frames have been sent since (shown or filtered out). */
export const frameIsOld = S => S.mode === "realtime" && !!S.sim?.steps[S.step]?.state && S.step < S.sim.steps.length - 1;
/** What the device panel adds under an old frame: Follow newest helps only if a newer frame passes the filters. */
export function oldFrameNote(S) {
  if (!frameIsOld(S)) return "";
  for (let i = S.sim.steps.length - 1; i > S.step; i--) if (shown(S, S.sim.steps[i])) return "Press Follow newest to see the network now.";   // from the end: quick however long the capture
  return "Newer frames are hidden by the filters.";
}
export const isFollowedFrame = (S, st) => !!S.followedTest && st.action === S.followedTest.k;
export const shown = (S, st) => !S.hidden.has(st.kind) && (S.mode !== "sim" || matchesCapture(S.capture, st)) && (!S.onlyTest || isFollowedFrame(S, st));

/** The nearest frame after (dir 1) or before (dir -1) the current one whose protocol is not filtered out; -1 / null at the ends. */
export function nextShown(dir) {
  const steps = state.sim.steps;
  for (let i = state.step + dir; i >= 0 && i < steps.length; i += dir) {
    const st = steps[i];
    if (shown(state, st) && (!state.followedTest || isFollowedFrame(state, st))) return i;
  }
  return dir < 0 ? -1 : null;
}

// ---------------------------------------------------------------- loading

async function fetchJson(url) { const r = await fetch(url); if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`); return r.json(); }
const dataBase = () => new URL("examples/", document.baseURI);   // examples/ and docs/labs/ sit next to index.html (see vite.config.js)

export const setLabGrouping = by => set({labGrouping: by === "tasks" ? "tasks" : "course"});
let labSections = [];   // the task-list sections of examples/index.json, for grouping the Lab list by task
/** The example list: examples/index.json when it exists, else the built-in list. */
async function exampleList() {
  try {
    const idx = await fetchJson(new URL("index.json", dataBase()));
    if (Array.isArray(idx.labs)) { labSections = Array.isArray(idx.taskSections) ? idx.taskSections : []; return idx.labs.map(l => ({id: l.id, title: l.name || l.id,
      group: l.group, tasks: l.tasks, spec: new URL(l.spec, dataBase()).href, actions: l.actions && new URL(l.actions, dataBase()).href, project: l.project && new URL(l.project, dataBase()).href})); }
  } catch { /* not there yet */ }
  return EXAMPLES.map(e => ({...e, spec: new URL(`${e.id}/spec.json`, dataBase()).href, actions: new URL(`${e.id}/actions.json`, dataBase()).href}));
}

/** A lab's own `layout` (metres, as the engine reads it) as map positions, when it places every device. */
const specLayout = spec => validLayout(spec.layout, spec) ? Object.fromEntries(Object.entries(spec.layout).map(([n, p]) => [n, {x: p.x * MAP_UNITS_PER_METRE, y: p.y * MAP_UNITS_PER_METRE}])) : undefined;

async function loadExample(ex, index, initial = false) {
  const request = ++replacementRequest;
  let spec, actions, layout, annotations, capture;
  try {
    spec = await fetchJson(ex.spec);
    actions = ex.actions ? await fetchJson(ex.actions).catch(() => []) : [];
    const start = ex.project ? await fetchJson(ex.project).catch(() => null) : null;   // a lab's start project places its devices (wireless labs need the radios in range)
    // Course labs without a script ship a one-second wait for the terminal runner.
    if (start?.actions?.length === 0 && actions.length === 1 && actions[0]?.do === "wait" && actions[0].seconds === 1) actions = [];
    layout = start?.layout; annotations = start?.annotations; capture = start?.capture;
  } catch (error) {
    if (request === replacementRequest) throw error;
    return;
  }
  if (request !== replacementRequest) return;
  const open = () => {
    if (!load(spec, actions, ex.id, {id: `lab:${ex.id}`, layout: validLayout(layout, spec) ? layout : specLayout(spec), labValue: String(index), keepHash: initial, annotations, capture})) return;
    return showGuide(ex, spec, loadRevision);
  };
  return initial ? open() : replaceProject("Open example", open);
}

/** The lab's student guide in the side panel: the full guide docs/labs/<id>.md when there is one, else the README next to
 *  spec.json; hidden when there is neither. */
async function showGuide(ex, spec, revision, lab = spec) {
  try {
    const urls = [new URL(`../docs/labs/${ex.id}.md`, dataBase()), new URL("README.md", new URL(ex.spec, document.baseURI))];
    let text = null;
    for (const u of urls) { const r = await fetch(u).catch(() => null); if (r && r.ok && !/^text\/html/.test(r.headers.get("content-type") || "")) { text = await r.text(); break; } }
    if (text === null || revision !== loadRevision) return;
    // The guide is read with the lab's own device names; a button for a device that is gone or renamed is left out.
    const names = lab.nodes.map(n => n.name), first = (lab.nodes.find(n => n.kind === "router") || lab.nodes.find(n => n.kind !== "switch") || {}).name || null;
    set({guide: renderGuide(text, names, first, lab === spec ? {} : {present: spec.nodes.map(n => n.name)})});
  } catch { /* no guide: nothing to show */ }
}

/** A lab's project id is "lab:NAME", or "lab:NAME:OWN" for a copy that came in a share link. The id is read from a file anyone can
 *  edit, so it only counts when it names a lab in the Lab list, and nothing is built from it. */
const labOf = id => state.examples.find(ex => id === `lab:${ex.id}` || id?.startsWith(`lab:${ex.id}:`));

/** A project that came from a lab gets the lab's guide again. Nothing else of the lab is loaded. */
async function restoreGuide(spec, revision) {
  const ex = !spec.instructions && labOf(projectId);
  if (ex) await showGuide(ex, spec, revision, await fetchJson(ex.spec).catch(() => spec));
}

export const showErrors = list => set({errors: list});
const networkProblem = ({path, message}) => path === "$.instructions" ? message : `The network file has a problem at ${path}: ${message}`;
/** A change made on screen that the network cannot hold: the device and what is wrong, not a place in a file. */
const editProblem = ({path, message}, spec) => {
  const named = message.replace(/^node "([^"]*)": /, "$1: "), n = spec.nodes[/^\$\.nodes\[(\d+)\]/.exec(path)?.[1]];
  return named !== message || !n || message.includes(n.name) ? named : `${n.name}: ${message}`;
};
// A cable run that cannot work (too long, wrong connector or fiber) is something to find on the map, where the cable shows why: not a
// problem with the file, so it gets no notice.
// Each notice is {text, cable}: `cable` is set for a cable that stays down, as both its ends and what is wrong with it, told without their names.
const notices = (spec, warnings, problem = networkProblem) => warnings.flatMap(w => {
  const link = /^\$\.links\[(\d+)\]/.exec(w.path), l = link && spec.links[+link[1]];
  if (l && w.message.endsWith("stays down)")) return hasDetail(l[3]) ? [] : [{text: downNotice(l, w.message), cable: JSON.stringify([l[0], l[1], w.message.replaceAll(l[0], "<a>").replaceAll(l[1], "<b>")])}];
  if (l && /has no "dce"/.test(w.message)) return [];   // the warning for the same cable staying down says it
  return [{text: `Warning: ${w.plain ? w.message : problem(w, spec)}`}];
});
/** A cable that loads and stays down is something in the network, not a fault of the file: the devices and ports at both ends, and why. */
function downNotice(link, message) {
  const [a, b] = link, words = ref => ref.replace(":", " ");
  let why = message.replace(/ \(the link loads and stays down\)$/, "").replace(/^(line protocol down|wrong cable): /, "");
  if (why.startsWith("no DCE end chosen")) why = "neither end is set as the DCE, the end that sets the clock";
  why = why.replace(`${a}–${b} needs `, "it needs ").replaceAll(a, words(a)).replaceAll(b, words(b));
  return `Warning: The cable from ${words(a)} to ${words(b)} stays down: ${why}.`;
}
// A lab's own faulty cables are its exercise: they are not announced when it opens or while it is being worked on.
let labsOwn = new Set();
/** Requests of a console ping in a storm that wait for their turn: another project ends them. */
const stormProbes = new Set();
/** They stay its own under a device's new name (and under the old one, for Undo). A rename leaves every device in its place in the list. */
function keepLabsOwn(from, to) {
  if (!labsOwn.size || from?.nodes.length !== to.nodes.length) return;
  const renamed = new Map(from.nodes.map((n, i) => [n.name, to.nodes[i].name]).filter(([a, b]) => a !== b));
  if (!renamed.size) return;
  const end = ref => { const at = ref.indexOf(":"), name = ref.slice(0, at); return (renamed.get(name) ?? name) + ref.slice(at); };
  for (const cable of [...labsOwn]) { const [a, b, why] = JSON.parse(cable); labsOwn.add(JSON.stringify([end(a), end(b), why])); }
}
const actionsProblem = ({path, message}) => `The actions file has a problem at ${path}: ${message}`;
const fileTypeHelp = "That file is not a project, network file or actions file. Choose a .opr, .json or .yaml file.";

let loading = false;
let loadRevision = 0, replacementRequest = 0, projectId, savedProject;
function replaceProject(label, apply) {
  const editors = unsavedText();
  if (!state.dirty && !editors.length) return apply();
  set({replacement: {label, apply, changes: state.dirty, editors}});
}
export function answerReplacement(proceed) {
  const pending = state.replacement;
  if (!pending) return;
  set({replacement: null});
  if (proceed) return pending.apply();
}
/** Show a spec. Problems with the spec or the actions are listed instead of thrown. */
export function load(spec, actions = [], name = "", options = {}) {
  const v = validateSpec(spec);
  const errs = v.errors.map(networkProblem);
  if (v.ok) for (const e of validateActions(actions, spec).errors) errs.push(actionsProblem(e));
  const said = notices(spec, v.warnings), lab = options.labValue !== undefined;
  showErrors(errs.concat(said.filter(n => !(lab && n.cable)).map(n => n.text)));
  if (!v.ok) return false;
  for (const timer of stormProbes) clearTimeout(timer);
  stormProbes.clear();
  labsOwn = new Set(lab ? said.map(n => n.cable).filter(Boolean) : []);
  commitAnnotations();   // a note still being typed belongs to the project that is closing
  spec = pinMacs(spec);   // a project saved before phones kept their address gets the one it had
  stop();
  loading = true;
  loadRevision++;
  replacementRequest++;
  restoredDraft = options.restoredDraft ?? null;
  projectId = options.id ?? newProjectId();
  for (const console of state.sessions.values()) disposeConsole(console);
  backend.resetManagement();
  const {hide, ...capture} = cleanCapture(options.capture ?? NO_CAPTURE);
  set({hidden: new Set(hide), capture});
  set({annotations: withIds(cleanAnnotations(options.annotations)), selNote: null, noteFocus: null, noteUndo: [], noteRedo: []});
  const layout = validLayout(options.layout, spec) ? options.layout : savedLayout(spec);
  set({spec, actions: errs.length ? [] : actions, script: errs.length ? [] : actions, actionsMsg: "", name, cut: new Set(), selected: null, selCable: null, pending: null, picker: null, serialAsk: null, cableMsg: "", sessions: new Map(), console: null, guide: null, badge: validatedAgainst(spec),
    savedPositions: !!layout, pos: snapParts(spec, layout ?? autoLayout(spec)), dirty: false, replacement: null, undoDelete: null, deleteMsg: "", projectMsg: "", captureMsg: "", shareMsg: "",
    tool: "select", placing: null, labValue: options.labValue ?? "", project: loadRevision, editingChecks: false});   // a guide belongs to the example it came with; loadExample shows it again
  rebuildLive();
  checkpoint = snapshot();
  set({past: [], future: []});
  savedProject = projectToFile(currentProject());
  loading = false;
  awaited.clear();
  if (options.labValue === undefined) restoreGuide(spec, loadRevision);
  if (!options.keepHash) clearShareHash();
  reportLoaded(options.fromFile);
  return true;
}

/** Save the teacher's practice checks in the project. The network itself does not change. */
export function setChecks(checks, instructions = state.spec.instructions) {
  const spec = {...state.spec};
  if (instructions) spec.instructions = instructions; else delete spec.instructions;
  if (checks.length) spec.checks = checks; else delete spec.checks;
  set({spec});
  autosave();
}

// ---------------------------------------------------------------- project file format (browser and desktop)

const PROJECT_FORMAT = "opr-project", PROJECT_VERSION = 1;
const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
const validLayout = (layout, spec) => isRecord(layout) && spec.nodes.every(({name}) => Object.hasOwn(layout, name)) &&
  Object.values(layout).every(point => Number.isFinite(point?.x) && Number.isFinite(point?.y));

/** An autosave can hold positions that were lost (stored as null). Those devices get a place; the others stay where they are. */
function withLostPositions(layout, spec) {
  const lost = p => p?.x === null || p?.y === null;
  if (!isRecord(layout) || !Object.values(layout).some(lost)) return layout;
  const kept = Object.values(layout).filter(p => !lost(p));
  if (!kept.length) return autoLayout(spec);
  const left = Math.min(...kept.map(p => p.x)), below = Math.max(...kept.map(p => p.y)) + 100;
  const at = new Map();   // the parts of a home router share one place
  return Object.fromEntries(Object.entries(layout).map(([name, p]) => {
    if (!lost(p)) return [name, p];
    const home = homeRouterOfPart(spec, name) || name;
    if (!at.has(home)) at.set(home, {x: left + at.size % 6 * 120, y: below + Math.floor(at.size / 6) * 100});
    return [name, at.get(home)];
  }));
}

export function projectToFile({spec, actions = [], layout = null, id, annotations, capture}) {
  layout ??= autoLayout(spec);
  const drawn = cleanAnnotations(annotations);   // beside `layout`, not in it: versions without notes still open the file
  return JSON.stringify({format: PROJECT_FORMAT, version: PROJECT_VERSION, spec, actions, layout, ...(drawn.length ? {annotations: drawn} : {}), ...(capture && hasCapture(cleanCapture(capture)) ? {capture: cleanCapture(capture)} : {}), id}, null, 2) + "\n";
}

export function fileToProject(text, {includeId = false, recover = false} = {}) {
  if (typeof text !== "string" || !text.trim()) throw new Error("The project file is empty or unreadable.");
  const input = text.trim();
  let data;
  try { data = JSON.parse(input); }
  catch {
    try { data = parseYaml(input); }
    catch (error) { throw new Error(`${fileTypeHelp} ${error.message}`); }
  }
  const bundled = isRecord(data) && Object.hasOwn(data, "format") &&
    (data.format === PROJECT_FORMAT || Object.hasOwn(data, "spec") || !Object.hasOwn(data, "nodes"));
  if (bundled && data.format !== PROJECT_FORMAT) throw new Error("Unrecognized project format.");
  if (bundled && data.version !== PROJECT_VERSION) throw new Error("Unsupported project file version.");
  let {spec, actions, layout} = bundled ? data : {spec: data, actions: [], layout: null};
  const v = validateSpec(spec);
  if (!v.ok) throw new Error(networkProblem(v.errors[0]));
  if (bundled) {
    const a = validateActions(actions, spec);
    if (!a.ok) throw new Error(actionsProblem(a.errors[0]));
    if (recover) layout = withLostPositions(layout, spec);
    if (!validLayout(layout, spec)) throw new Error("Invalid layout. Each device needs finite x and y coordinates.");
  }
  const project = {spec, actions, layout};
  const drawn = bundled ? cleanAnnotations(data.annotations) : [];
  if (drawn.length) project.annotations = drawn;
  const capture = cleanCapture(bundled ? data.capture : null);
  if (hasCapture(capture)) project.capture = capture;
  if (includeId && bundled && typeof data.id === "string" && /^[\w:-]{1,80}$/.test(data.id)) project.id = data.id;
  return project;
}

const currentCapture = () => ({hide: [...state.hidden].sort(), ...state.capture});
const currentProject = () => ({spec: backend.exportSpec(), actions: state.actions, layout: state.pos, id: projectId, annotations: state.annotations, capture: currentCapture()});

export async function saveProject() {
  if (!state.spec || state.savingProject) return;
  const revision = loadRevision;
  const contents = projectToFile(currentProject());
  set({savingProject: true, projectMsg: ""});
  try {
    if (typeof window.oprDesktop?.saveProject === "function") {
      const result = await window.oprDesktop.saveProject(contents);
      if (result === false || result === null) return;
    } else download(`${fileBase()}.opr`, contents);
    if (revision === loadRevision) {
      savedProject = contents;
      const dirty = projectToFile(currentProject()) !== contents;
      set({dirty, projectMsg: dirty ? "Project saved. There are newer unsaved changes." : "Project saved."});
    }
  } catch (error) {
    if (revision === loadRevision) showErrors([`Could not save project. ${error.message}`]);
  }
  finally { set({savingProject: false}); }
}

function openProjectContents(text, name, {actionsText, fromFile = false} = {}) {
  let project;
  try { project = fileToProject(text, {includeId: true}); }
  catch (error) { throw /\.opr$/i.test(name) && error.message.startsWith(fileTypeHelp) ? new Error(fileTypeHelp) : error; }
  const {spec, actions, layout, id, annotations, capture} = project;
  let script = actions;
  if (actionsText != null) {   // a plain spec opened together with the actions file that sits beside it
    try { script = JSON.parse(actionsText); }
    catch (error) { throw new Error(`The actions file could not be read: ${error.message}`); }
    const v = validateActions(script, spec);
    if (!v.ok) throw new Error(actionsProblem(v.errors[0]));
  }
  return replaceProject("Open project", () => load(spec, script, name, {layout, id, fromFile, annotations, capture}));
}

/** The desktop hook: `window.oprDesktop.openProject()` resolves to the project file's text, or `{text, name, actionsText?}`
 *  (a plain spec JSON/YAML plus the `.actions.json` beside it), or null when the dialog was cancelled. */
export async function openDesktopProject() {
  const request = ++replacementRequest;
  if (state.replacement) set({replacement: null});   // a question about an earlier file: answered later, that project would be saved over this file
  try {
    const result = await window.oprDesktop.openProject();
    if (request !== replacementRequest || result == null) return;
    if (typeof result === "string") openProjectContents(result, "", {fromFile: true});
    else openProjectContents(result.text, String(result.name ?? ""), {actionsText: result.actionsText, fromFile: true});
  } catch (error) {
    if (request === replacementRequest) showErrors([`Could not open project. ${error.message}`]);
  }
}

// ---------------------------------------------------------------- browser recovery

const LEGACY_AUTOSAVE = "studio-autosave", AUTOSAVE_PREFIX = "studio-recovery:", RECOVERY_LIMIT = 5;
const newProjectId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;   // the second for plain http; only characters fileToProject accepts

function readHistory(id) {
  try {
    const entries = JSON.parse(localStorage.getItem(AUTOSAVE_PREFIX + id));
    return Array.isArray(entries) ? entries.filter(a => a && Number.isFinite(a.time) && typeof a.contents === "string" &&
      typeof a.label === "string" && Number.isInteger(a.devices)) : [];
  } catch { return []; }
}

function recoveryEntries() {
  try {
    return Object.keys(localStorage).filter(key => key.startsWith(AUTOSAVE_PREFIX))
      .flatMap(key => {
        const id = key.slice(AUTOSAVE_PREFIX.length);
        return readHistory(id).map(entry => ({...entry, historyId: id, id: entry.draft ? entry.projectId ?? id : id}));
      }).sort((a, b) => b.time - a.time);
  } catch { return []; }
}

function migrateAutosave() {
  try {
    const old = JSON.parse(localStorage.getItem(LEGACY_AUTOSAVE));
    if (!old || !validateSpec(old.spec).ok) return;
    const {spec} = old, actions = old.actions ?? [];
    if (!validateActions(actions, spec).ok) return;
    const contents = projectToFile({spec, actions, layout: validLayout(old.pos, spec) ? old.pos : autoLayout(spec)});
    if (!readHistory("legacy").length) localStorage.setItem(AUTOSAVE_PREFIX + "legacy", JSON.stringify([
      {time: Date.now(), contents, label: spec.name || old.name || "Recovered project", devices: spec.nodes.length}
    ]));
    localStorage.removeItem(LEGACY_AUTOSAVE);
  } catch { /* Keep recovery available when this browser allows it. */ }
}

/** Mark the project changed and keep a recovery copy. `keepDelete`: a change to notes and boxes leaves "Undo delete" on offer.
 *  `draft`: text still being typed; each edit owns a separate key so concurrent tabs cannot overwrite it. */
const DRAFT_LIMIT = 10;
let draftKey = null, restoredDraft = null;
// Quick automatic changes (one ping adds an action for each reply) share one recovery copy. A burst lasts this long from its
// first change, however many follow, so a steady run of them still leaves older copies.
const BURST_MS = 10_000;
let burstCopy = null;   // {id, since, time, contents}: the newest copy this tab wrote for the burst

// Another tab may have continued editing since the recovery list was opened.
export function discardDraft(entry) {
  if (!entry?.draft || !entry.historyId) return;
  try {
    const key = AUTOSAVE_PREFIX + entry.historyId;
    const history = readHistory(entry.historyId);
    const index = history.findIndex(a => a.draft && a.time === entry.time && a.contents === entry.contents);
    if (index >= 0) {
      history.splice(index, 1);
      if (history.length) localStorage.setItem(key, JSON.stringify(history));
      else localStorage.removeItem(key);
    }
    refreshAutosaves();
  } catch { set({projectMsg: "Could not remove the unfinished note."}); }
}

function autosave({keepDelete = false, draft = false, finishDraft = false, burst = false} = {}) {
  if (loading || !state.spec) return;
  recordEdit();
  const contents = projectToFile(currentProject());
  const dirty = contents !== savedProject;
  set({dirty, projectMsg: "", ...(keepDelete ? {} : {undoDelete: null, deleteMsg: ""})});
  try {
    const entry = {time: Date.now(), contents, label: state.spec.name || state.name || "Untitled", devices: state.spec.nodes.length};
    if (draft) {
      if ((!draftKey || !localStorage.getItem(draftKey)) && recoveryEntries().filter(a => a.draft).length >= DRAFT_LIMIT) {
        set({projectMsg: "There are already 10 unfinished notes. Save the project to keep your changes."});
        return;
      }
      draftKey ??= AUTOSAVE_PREFIX + "draft:" + newProjectId();
      const changed = state.annotations.find((a, i) => a.text !== noteBefore[i]?.text);
      const preview = changed?.text?.trim().slice(0, 60);
      localStorage.setItem(draftKey, JSON.stringify([{...entry, draft: true, projectId, preview}]));
    } else {
      const history = readHistory(projectId);
      if ((history[0]?.draft || history[0]?.contents !== contents) && (dirty || history.length || finishDraft && (draftKey || restoredDraft))) {
        // Keep drafts written by older versions outside the normal history limit.
        // Within a burst the newest copy is written over, but only while it is still the one this tab wrote for it.
        const over = burst && burstCopy?.id === projectId && entry.time - burstCopy.since < BURST_MS &&
          history[0]?.time === burstCopy.time && history[0].contents === burstCopy.contents;
        let count = 1;
        const kept = history.slice(over ? 1 : 0).filter(a => a.draft || ++count <= RECOVERY_LIMIT);
        localStorage.setItem(AUTOSAVE_PREFIX + projectId, JSON.stringify([entry, ...kept]));
        burstCopy = burst ? {id: projectId, since: over ? burstCopy.since : entry.time, time: entry.time, contents} : null;
      }
      // Only retire unfinished copies after a normal copy is safely stored.
      if (finishDraft) {
        if (draftKey) localStorage.removeItem(draftKey);
        if (restoredDraft) discardDraft(restoredDraft);
        restoredDraft = null;
      }
    }
    set({autosaves: recoveryEntries()});
  } catch { set({projectMsg: "Could not keep a recovery copy. Save the project before closing."}); }
}

export function refreshAutosaves() { set({autosaves: recoveryEntries()}); }
export function restoreAutosave(entry = state.autosaves[0]) {
  if (!entry) return false;
  try {
    const {spec, actions, layout, annotations, capture} = fileToProject(entry.contents, {recover: true});
    return replaceProject("Restore autosave", () => load(spec, actions, entry.label, {id: entry.id, layout, annotations, capture, restoredDraft: entry.draft ? entry : null}));
  } catch (error) { showErrors([`Could not restore autosave. ${error.message}`]); return false; }
}

const layoutKey = spec => "studio-layout:" + (spec.name || "") + ":" + spec.nodes.map(n => n.name).join(",");
function savedLayout(spec) {
  try {
    const layout = JSON.parse(localStorage.getItem(layoutKey(spec)));
    return validLayout(layout, spec) ? layout : null;
  } catch { return null; }
}
function rememberLayout() {
  try { localStorage.setItem(layoutKey(state.spec), JSON.stringify(state.pos)); } catch { /* ignore */ }
}
export function saveLayout() { if (state.dragging) set({dragging: false}); rememberLayout(); autosave(); }

// ---------------------------------------------------------------- share link: the network and its actions in the URL hash (no server)

const SHARE_PREFIX = "#share=", SHARE_MAX = 32000;   // characters of link; longer links are refused with a message
function clearShareHash() {
  if (location.hash.startsWith(SHARE_PREFIX)) history.replaceState(history.state, "", location.pathname + location.search);
}
const b64url = bytes => btoa(Array.from({length: Math.ceil(bytes.length / 8192)}, (_, i) => String.fromCharCode(...bytes.subarray(i * 8192, (i + 1) * 8192))).join("")).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = t => Uint8Array.from(atob(t.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
async function pipe(bytes, stream) { return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer()); }
/** The hash that restores this network: deflated JSON of the spec, actions and map positions. */
export async function shareHash() {
  const raw = new TextEncoder().encode(JSON.stringify({v: 1, spec: backend.exportSpec(), actions: state.actions, name: state.name, pos: state.pos, ...(labOf(projectId) ? {lab: labOf(projectId).id} : {}), ...(state.annotations.length ? {annotations: cleanAnnotations(state.annotations)} : {}), ...(hasCapture(currentCapture()) ? {capture: currentCapture()} : {})}));
  return SHARE_PREFIX + b64url(await pipe(raw, new CompressionStream("deflate-raw")));
}
/** Load what a share hash holds. Returns false (and shows why) when it is not a valid share link. */
export async function loadShareHash(hash) {
  try {
    const a = JSON.parse(new TextDecoder().decode(await pipe(unb64url(hash.slice(SHARE_PREFIX.length)), new DecompressionStream("deflate-raw"))));
    if (!a || !a.spec || !Array.isArray(a.spec.nodes)) throw new Error("no network in it");
    // its own id, so that changes to it do not push out the recovery copies of the opener's own work on that lab
    const lab = state.examples.find(ex => ex.id === a.lab);
    return load(a.spec, Array.isArray(a.actions) ? a.actions : [], a.name || "shared",
      {keepHash: true, id: lab && `lab:${lab.id}:${newProjectId()}`, layout: validLayout(a.pos, a.spec) ? a.pos : null, annotations: a.annotations, capture: a.capture});
  } catch (e) { showErrors([`The share link could not be opened: ${e.message || e}`]); return false; }
}
export async function shareLink() {
  if (!state.spec) return;
  const revision = loadRevision;
  let link; try { link = location.href.split("#")[0] + await shareHash(); } catch (e) { set({shareMsg: `The link could not be made: ${e.message || e}`}); return; }
  if (revision !== loadRevision) return;
  if (link.length > SHARE_MAX) { set({shareMsg: `This network is too large for a link (${link.length} characters, the limit is ${SHARE_MAX}). Use Save project and send the file.`}); return; }
  history.replaceState(null, "", link.slice(link.indexOf("#")));
  let message = "Link copied.";
  try { await navigator.clipboard.writeText(link); } catch { message = "Copy the link from the address bar."; }
  if (revision === loadRevision) set({shareMsg: message});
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
async function openFile(file, apply) {
  const request = ++replacementRequest;
  try {
    const contents = await readFile(file);
    if (request === replacementRequest) apply(contents, file.name);
  } catch (error) {
    if (request === replacementRequest) showErrors([`${file.name}: ${error.message}`]);
  }
}
export const openProjectFile = file => openFile(file, openProjectContents);
export const openSpecFile = file => openFile(file, (text, name) => {
  let spec;
  try { spec = parseData(text, name); }
  catch (error) { throw new Error(`${fileTypeHelp} ${error.message}`); }
  const v = validateSpec(spec);
  if (!v.ok) return showErrors(v.errors.map(networkProblem));
  return replaceProject("Open network file", () => load(spec, [], name));
});
export async function openActionsFile(file) {
  set({actionsMsg: ""});
  const revision = loadRevision;
  try {
    const actions = parseData(await readFile(file), file.name);
    if (revision !== loadRevision || !state.spec) return;
    const v = validateActions(actions, state.spec);
    if (!v.ok) return showErrors(v.errors.map(actionsProblem));
    showErrors([]);
    if (rebuildLive(actions)) set({script: actions, actionsMsg: `${actions.length} action${actions.length === 1 ? "" : "s"} loaded`});
  } catch (err) { if (revision === loadRevision) showErrors([`The actions file could not be read: ${file.name}: ${err.message}`]); }
}
export const chooseLab = i => {
  const ex = state.examples[+i];
  if (ex) loadExample(ex, i).catch(e => showErrors([String(e)]));
};

// ---------------------------------------------------------------- running the engine

// One live network per project (live/project.js). Loading (re)starts it; every other change is applied to it while it runs.
const manualClock = typeof window !== "undefined" && !!window.__oprManualClock;   // tests: nothing moves unless a test advances the clock
/** Tests only: `window.__oprWarmStart = true` opens a project settled (the old behaviour, live/project.js `warm`) so checks that are not about start-up need not wait for it. A user never sets it: a project opens cold. */
const warmStart = () => typeof window !== "undefined" && !!window.__oprWarmStart;
const live = new Live({manual: manualClock, onChange: () => syncLive()});
let lastAnalysis = 0;
const awaited = new Set();   // actions whose result is still to be read out
let learned = false;   // VLANs arrived by VTP and have not been autosaved
function announceResults() {
  if (!awaited.size) return;
  for (const record of live.sim.actions) if (!record.pending && awaited.delete(record.action)) announce(actionSummary(record));
}
/** Copy what the live network published into the page state (the analysis at most 4 times a second: it walks every device). */
function syncLive(force = false) {
  if (!live.net || !live.sim) return;
  if (live.net.vtpLearned?.size) backend.absorb();   // VLANs a switch learned by VTP are part of the project (setLearned)
  if (learned && !loading) { learned = false; autosave({keepDelete: true, burst: true}); }
  const t = Date.now(), patch = {sim: live.sim, stopped: !!live.failed, clock: {running: live.running, scale: live.scale, lagging: !!live.clock?.lagging, t: live.net.time}};
  if (!live.failed && (force || t - lastAnalysis > 250 || !state.an)) { patch.an = live.analysis(); lastAnalysis = t; }
  if (state.mode === "realtime" || live.failed) patch.playing = live.running;
  if (state.follow && state.mode === "realtime") { const n = newestShown(live.sim.steps); if (n !== state.step) patch.step = n; }
  set(patch);
  announceResults();
}
const newestShown = steps => { for (let i = steps.length - 1; i >= 0; i--) if (shown(state, steps[i])) return i; return -1; };
live.onTrim(({trimmed}) => {   // older frames were dropped from the ring: every index moves down
  const pin = state.inspect && state.inspect.pin;
  set({step: Math.max(-1, state.step - trimmed), ...(pin !== null && pin !== undefined ? {inspect: {pin: pin - trimmed >= 0 ? pin - trimmed : null}} : {})});
});

function abortRebuiltProbes() {
  for (const c of state.sessions.values()) if (c.cli.busy) {
    c.cli.abort();
    c.log += "The network was rebuilt: the running ping or traceroute was stopped.\n";
  }
}

/** Start the project's network from the spec and schedule its scripted actions from the beginning. */
function rebuildLive(actions = state.actions) {
  stop();
  try { live.build(state.spec, actions, state.cut, {warm: warmStart(), layout: radioLayout(state.pos)}); }
  catch (e) { showErrors([String(e.message || e)]); return false; }
  abortRebuiltProbes();   // any console probe belonged to the old network
  awaited.clear();
  live.setScript(actions);
  set({actions, step: -1, inspect: null, follow: false, followedTest: null, onlyTest: false});
  syncLive(true);
  if (state.mode === "realtime") live.start();
  autosave();
  return true;
}

/** Make the running network match the project (a configuration edit, a cable cut or restored). The network is not rebuilt unless its shape changed. */
export function rerun(record = true) {
  let r;
  try { live.setLayout(radioLayout(state.pos)); live.setScript(state.actions); r = live.reconcile(state.spec, state.cut); }
  catch (e) { showErrors([String(e.message || e)]); return; }
  if (r.rebuilt) {
    abortRebuiltProbes();
    set({step: -1, inspect: null, followedTest: null, onlyTest: false});
    if (state.mode === "realtime") live.start();
  }
  syncLive(true);
  if (record) autosave();
}

/**
 * Unplug or replug cable i (a physical fault, held by Studio). A cable that is shut down is a different thing: its `shutdown` is in the spec, and this
 * undoes it (the card's "Bring up"), exactly as `no shutdown` would; an unplugged cable stays unplugged.
 */
export function toggleCut(i) {
  if (state.shut.has(i)) {
    const spec = JSON.parse(JSON.stringify(state.spec)), ends = new Set(state.spec.links[i].slice(0, 2));
    for (const n of spec.nodes) if (n.shutdown) {
      n.shutdown = n.shutdown.filter(p => !ends.has(`${n.name}:${p}`));
      if (!n.shutdown.length) delete n.shutdown;
    }
    return void edit(spec, state.actions, true);
  }
  const cut = new Set(state.cut);
  if (cut.has(i)) cut.delete(i); else cut.add(i);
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
  set({actions: acts}); showErrors([]); rebuildLive();   // the loss sits before the first TCP action: the script runs again from the start
}

// ---------------------------------------------------------------- playback

export function goto(k) {
  const n = state.sim.steps.length;
  set({step: Math.max(-1, Math.min(n - 1, k))});
}
/** The learner moved through the recorded frames themselves: stop following the newest one (Realtime keeps running; "Live" follows again). */
export function browse(k) { stop(); set({follow: false}); goto(k); }
export function followLive() { set({follow: true, followedTest: null, onlyTest: false}); syncLive(true); }
export function toggleTestFollow(test) {
  stop();
  if (state.followedTest === test) { set({followedTest: null, onlyTest: false}); return; }
  set({followedTest: test, follow: false});
  if (!isFollowedFrame(state, state.sim.steps[state.step] || {})) {
    goto(state.sim.steps.findIndex(st => isFollowedFrame(state, st) && shown(state, st)));
  }
}
export function setOnlyTest(onlyTest) {
  set({onlyTest});
  const current = state.sim.steps[state.step];
  if (onlyTest && (!current || !shown(state, current))) goto(state.sim.steps.findIndex(st => shown(state, st)));
}
/** After a filter changed: move off a frame that is now hidden, and keep the change with the project. */
function filtered() {
  const st = state.sim && state.sim.steps[state.step];
  if (state.step >= 0 && st && !shown(state, st)) { stop(); goto(nextShown(-1)); }
  autosave({keepDelete: true});
}
export function setFilter(kind, on) {
  const hidden = new Set(state.hidden); if (on) hidden.delete(kind); else hidden.add(kind);
  set({hidden});
  filtered();
}
/** The device and address filters of Simulation: {device?, address?}. */
export function setCapture(patch) { set({capture: {...state.capture, ...patch}}); filtered(); }
/** Realtime speed: how many simulated seconds pass per real second (1x is real time). */
export const setSpeed = exp => { const e = +exp; set({speedExp: e, speed: 2 ** e}); live.setScale(2 ** e); };
const interval = () => state.mode === "sim" ? state.simMs : 900 / state.speed;   // Simulation mode steps at its own interval
let timer = null;
/** One more frame at the live edge: ask the running network for its next event that puts a frame on a cable (Simulation mode's capture). */
function captureNext() {
  if (state.followedTest) {
    live.stepToNextFrame({action: state.followedTest, accepts: st => shown(state, st)});
    return nextShown(1);
  }
  for (let k = 0; k < 400; k++) {
    if (!live.stepToNextFrame()) return null;
    const n = nextShown(1); if (n !== null) return n;
  }
  return null;
}
export function play() {
  if (state.mode === "realtime") { live.start(); set({playing: true}); syncLive(true); return; }   // the clock runs: the network lives on its own
  set({playing: true});
  const tick = () => { if (!state.playing) return; const nx = nextShown(1) ?? captureNext(); if (nx === null) return stop(); goto(nx); timer = setTimeout(tick, interval()); };
  tick();
}
export function stop() { clearTimeout(timer); if (state.playing && state.mode !== "realtime") set({playing: false}); }
/** Realtime: freeze or resume the clock. Simulation: auto-play on or off. */
export const togglePlay = () => {
  if (state.mode === "realtime") { if (live.running) { live.pause(); set({playing: false}); } else play(); return; }
  state.playing ? stop() : play();
};
export const stepForward = () => { stop(); const n = nextShown(1) ?? captureNext(); if (n !== null) { if (state.mode === "realtime" && n < state.sim.steps.length - 1) set({follow: false}); goto(n); } };
export const stepBack = () => { stop(); set({follow: false}); goto(nextShown(-1)); };
export const toStart = () => { stop(); set({follow: false}); goto(-1); };
export const playbackInterval = interval;
/** Fast forward: move the network `seconds` of simulated time at once (its frames are recorded like any other). */
export function fastForward(seconds) { live.advance(+seconds || 0); syncLive(true); }
/** Start the network again after an error stopped it (the project's configuration is kept; the network powers on anew). */
export const restartSimulation = () => rebuildLive();
/** The live network (the console, the tests and the logging layer attach to it). */
export const liveNetwork = () => live.net;
export const liveBus = () => live.bus;

// ---------------------------------------------------------------- selection, dragging, editing

export function select(name) { commitAnnotations(); set({selected: state.selected === name && !state.also.length ? null : name, selCable: null, selNote: null}); }
/** The selected devices: none, one, or several (Ctrl+A, Shift+click). */
export const selection = () => state.selected ? [state.selected, ...state.also] : [];
const selectMany = ([first = null, ...also]) => { commitAnnotations(); set({selected: first, also, selWall: null, selCable: null, selNote: null}); };
export const toggleSelected = name => selectMany(selection().includes(name) ? selection().filter(n => n !== name) : [...selection(), name]);
/** Every device on the map (a home router is one device). */
export const selectAll = () => selectMany(state.spec.nodes.map(n => n.name).filter(n => !homeRouterOfPart(state.spec, n)));
export const clearSelection = () => { commitAnnotations(); set({selected: null, selNote: null, selCable: null, selWall: null}); };

// ---------------------------------------------------------------- notes and boxes on the map (annotations.js)
// A change is shown at once (changeAnnotation) and becomes one undo step, saved with the project, on commitAnnotations:
// a drag or the typing of a note is one step. The network is never touched.

const NOTE_HISTORY = 100;
let noteId = 0, noteBefore = null, noteTimer = null;
let changeSeq = 0;   // orders note changes against a delete, so that undo takes back the newest first
const withIds = list => list.map(a => ({...a, id: ++noteId}));

const noteStep = list => ({list, seq: ++changeSeq});
/** A recovery copy of what is being typed now, without ending the edit. */
function keepTyping() {
  clearTimeout(noteTimer);
  if (noteBefore) autosave({keepDelete: true, draft: true});
}
export function finishNote() {
  if (!noteBefore && restoredDraft) autosave({keepDelete: true, finishDraft: true});
  else commitAnnotations();
}
export function commitAnnotations() {
  clearTimeout(noteTimer);
  const before = noteBefore;
  noteBefore = null;
  if (!before) return;
  if (JSON.stringify(before) !== JSON.stringify(state.annotations)) set({noteUndo: [...state.noteUndo, noteStep(before)].slice(-NOTE_HISTORY), noteRedo: [], future: []});
  autosave({keepDelete: true, finishDraft: true});
  draftKey = null;
}
export function changeAnnotation(id, patch) {
  noteBefore ??= state.annotations;
  set({annotations: state.annotations.map(a => a.id === id ? {...cleanAnnotation({...a, ...patch}) ?? a, id} : a), dirty: true});
  clearTimeout(noteTimer);
  noteTimer = setTimeout(keepTyping, 500);
}
/** Add a note or a box with its top left corner at `at`. Returns its id, or null when the map is full. */
export function addAnnotation(type, at) {
  commitAnnotations();
  if (!state.spec || state.annotations.length >= MAX_ITEMS) return null;
  const item = {...cleanAnnotation({type, ...at}), id: ++noteId};
  noteBefore = state.annotations;
  set({annotations: [...state.annotations, item], selNote: item.id, selected: null, selCable: null, tool: "select", placing: null, ...reset()});
  commitAnnotations();
  return item.id;
}
export function selectAnnotation(id) {
  if (id !== state.selNote) commitAnnotations();
  set({selNote: id, ...(id === null ? {} : {selected: null, selCable: null})});
}
export function removeAnnotation(id) {
  commitAnnotations();
  noteBefore = state.annotations;
  set({annotations: state.annotations.filter(a => a.id !== id), selNote: state.selNote === id ? null : state.selNote});
  commitAnnotations();
}
function stepAnnotations(from, to) {
  commitAnnotations();
  const step = state[from].at(-1);
  if (!step) return false;
  const {list} = step;
  set({[from]: state[from].slice(0, -1), [to]: [...state[to], noteStep(state.annotations)], annotations: list, selNote: list.some(a => a.id === state.selNote) ? state.selNote : null});
  autosave({keepDelete: true});
  return true;
}
// ---------------------------------------------------------------- walls (part of the network: spec.walls, in metres)
const editWalls = walls => {
  const spec = structuredClone(state.spec);
  if (walls.length) spec.walls = walls; else delete spec.walls;
  return edit(spec, state.actions, true);
};
export const selectWall = i => set({selWall: i, ...(i === null ? {} : {selected: null, selCable: null, selNote: null})});
export function addWall() {
  if (!state.spec) return;
  const at = viewCorner(), walls = state.spec.walls || [];
  if (editWalls([...walls, {x: Math.round((at.x + 40) / MAP_UNITS_PER_METRE), y: Math.round((at.y + 40) / MAP_UNITS_PER_METRE), w: 20, h: 15}])) set({selWall: walls.length, selected: null, selCable: null, selNote: null, tool: "select", placing: null});
}
/** Move, resize or retune a wall. Undo goes back to how it was before the run of changes to this wall (arrow keys make many). */
export function changeWall(i, wall) {
  if (JSON.stringify(state.spec.walls[i]) === JSON.stringify(wall)) return true;
  const continuing = state.undoDelete?.wall === i;
  const held = continuing ? state.undoDelete : snapshot();
  if (!editWalls(state.spec.walls.map((w, k) => k === i ? wall : w))) return false;
  if (continuing) set({past: state.past.slice(0, -1)});
  set({undoDelete: {...held, seq: ++changeSeq, wall: i, button: "Undo wall change", done: "Wall change undone."}, deleteMsg: "Wall changed."});
  return true;
}
export function removeWall(i) {
  const undoDelete = {spec: backend.exportSpec(), actions: state.actions, pos: state.pos, cut: state.cut, seq: ++changeSeq};
  if (editWalls(state.spec.walls.filter((w, k) => k !== i))) set({selWall: null, undoDelete, deleteMsg: "Wall deleted."});
}

/** The toolbar's "+ Note" and "+ Box": placed near the top left of what the map shows now, and ready to type in. */
let viewCorner = () => ({x: 20, y: 20});
export const setViewCorner = fn => { viewCorner = fn; };
export function placeNote({x, y}) {
  const id = addAnnotation("note", {x, y});
  if (id !== null) set({noteFocus: {id}});
}
export function addAnnotationInView(type) {
  // "+ Note" waits for the click that says where. Pressed again (or twice from the keyboard), the note goes to the top left.
  if (type === "note" && state.tool !== "note") return setTool("note");
  let {x, y} = viewCorner();
  if (type === "note") while (state.annotations.some(a => a.type === type && Math.abs(a.x - x) < 60 && Math.abs(a.y - y) < 36)) y += 40;
  else {   // a box goes where its label is clear of the other boxes and of the devices, which are drawn above it
    const taken = () => state.annotations.some(a => a.type === "box" && Math.abs(a.x - x) < 240 && Math.abs(a.y - y) < 36) ||
      Object.values(state.pos).some(p => p.x > x - 40 && p.x < x + 140 && p.y > y - 50 && p.y < y + 52);
    for (let k = 0, left = x; k < 200 && taken(); k++) { x += 40; if (x > left + 800) { x = left; y += 40; } }
  }
  const id = addAnnotation(type, {x, y});
  if (id !== null) set({noteFocus: {id}});
}
export const undoAnnotations = () => stepAnnotations("noteUndo", "noteRedo");
export const redoAnnotations = () => stepAnnotations("noteRedo", "noteUndo");
let checkpoint, restoring = false, clipboard;
function snapshot() {
  const {spec, actions, layout: pos} = currentProject();
  return {spec, actions, pos, cut: state.cut};
}
// What a device has saved (its startup configuration, the files in flash) is its own: saving makes no step, and going back does not lose it.
const SAVED = ["startupConfig", "configOld", "flash"];
// Devices, cables, places and settings make undo steps. Test packets and other actions do not.
const shape = ({spec, pos, cut}) => [JSON.stringify([{...spec, nodes: spec.nodes.map(n => ({...n, ...Object.fromEntries(SAVED.map(k => [k, undefined]))}))}, [...cut]]), JSON.stringify(pos)];
/** `spec` with what the devices of the present network have saved. */
function keepSaved(spec) {
  const nodes = backend.exportSpec().nodes, addresses = n => Object.values(n.macs ?? {});
  const byAddress = new Map(nodes.flatMap(n => addresses(n).map(mac => [mac, n]))), byName = new Map(nodes.map(n => [n.name, n]));
  return {...spec, nodes: spec.nodes.map(n => {
    // the same hardware, also under another name
    const now = addresses(n).map(mac => byAddress.get(mac)).find(Boolean) ?? byName.get(n.name);
    const kept = SAVED.filter(k => now?.kind === n.kind && Object.hasOwn(now, k));
    if (!kept.length) return n;
    const refit = JSON.stringify(now.modules) !== JSON.stringify(n.modules);   // going back over a module change
    const refitted = k => {
      try { return refitSaved(now[k], n.model, now.modules, n.modules); }
      catch (e) {
        if (!e.port) throw e;
        const [what, todo] = k === "configOld" ? ["file config.old", "Remove them from it"] : ["saved configuration", "Clear them and save, or erase the saved configuration"];
        throw new Error(`The ${what} has settings for ${e.port} on ${n.name}. ${todo}, then try again.`);
      }
    };
    return {...n, ...Object.fromEntries(kept.map(k => [k, refit && k !== "flash" && now[k] ? refitted(k) : now[k]]))};
  })};
}
let pasted = null, nudge = {at: 0};   // the paste that is running; the last device moved
function recordEdit() {
  const next = snapshot();
  const was = checkpoint && shape(checkpoint), is = shape(next);
  if (!restoring && was && (was[0] !== is[0] || was[1] !== is[1])) {
    const last = state.past.at(-1), names = Object.keys(next.pos);
    const moved = was[0] === is[0] ? names.filter(k => JSON.stringify(next.pos[k]) !== JSON.stringify(checkpoint.pos[k])).join() : null;
    // one step for a paste, and one for a run of nudges of one device
    const goesOn = last && ((pasted && last.pasted === pasted) || (moved && nudge.moved === moved && nudge.entry === last && Date.now() - nudge.at < 1000));
    const entry = goesOn ? last : {...checkpoint, seq: ++changeSeq, pasted};
    nudge = {moved, entry, at: Date.now()};
    set({past: goesOn ? state.past : [...state.past, entry].slice(-NOTE_HISTORY), future: [], noteRedo: []});
  }
  checkpoint = next;
}
/** Does the action still make sense on this network? A cable event names its device in a port, which the engine's check lets pass. */
function fits(action, spec) {
  return validateActions([action], spec).ok && !ed.namesPortOf(action, name => !spec.nodes.some(n => n.name === name)) && !namesRemovedPort(action, spec);
}
/** An address added to a port of a module that is not in the router. */
function namesRemovedPort(action, spec) {
  const n = action.do === "addr6" && spec.nodes.find(x => x.name === action.src);
  if (!n) return false;
  const port = String(action.iface).split(".")[0], has = modules => nodeModelPorts({model: n.model, modules}).some(p => p.name === port);
  return !has(n.modules) && moduleSlots(n.model).some(slot => ["serial", "gigabit"].some(card => has({[slot]: card})));
}
/** `action` with the start time `at` (undefined: none). Changing a start time is no undo step, so undo keeps the present one. */
function withStart(action, at) {
  if (action.at === at) return action;
  const next = {...action}; if (at === undefined) delete next.at; else next.at = at;
  return sameAction(next, action);
}
/** The actions after going back to `target`, in the order they have now: those made since stay, a renamed device's get its old name
 *  back, and those an edit removed (a deleted device's) return to their places. */
function actionsFor(target) {
  const then = new Set(target.spec.nodes.map(n => n.name)), gone = state.spec.nodes.map(n => n.name).filter(name => !then.has(name));
  const namesGone = a => gone.some(g => Object.values(a).includes(g)) || ed.namesPortOf(a, name => gone.includes(name));
  const before = new Map(target.actions.map(a => [actionId(a), a]));
  const result = state.actions.map(a => {
    const old = before.get(actionId(a));
    return !old || fits(a, target.spec) && !namesGone(a) ? a : withStart(old, a.at);
  });
  const have = new Set(result.map(actionId));
  target.actions.forEach((a, i) => {
    if (have.has(actionId(a)) || fits(a, state.spec)) return;
    const earlier = target.actions.slice(0, i).findLast(x => have.has(actionId(x)));
    result.splice(earlier ? result.findIndex(x => actionId(x) === actionId(earlier)) + 1 : 0, 0, a);
    have.add(actionId(a));
  });
  return result;
}

function travel(from, to, target = state[from].at(-1)) {
  if (!target) return false;
  const reverse = {...snapshot(), seq: ++changeSeq}, actions = actionsFor(target);
  restoring = true;
  try {
    set({pos: target.pos, selCable: null, selWall: null});
    let spec;
    try { spec = keepSaved(target.spec); }
    catch (e) { set({pos: reverse.pos}); showErrors([`${from === "past" ? "Undo" : "Redo"} could not go further. ${e.message}`]); return false; }
    if (!edit(spec, actions, true, target.cut)) { set({pos: reverse.pos}); return false; }
    // Turning the device back on can add another step above the loss.
    const index = target.lossSeq === undefined ? -1 : state[from].findIndex(step => step.seq === target.lossSeq);
    set({[from]: state[from].slice(0, index), [to]: [...state[to], reverse]});
    return true;
  } finally { restoring = false; }
}
export function undoLast() {
  commitAnnotations();
  const seq = state.noteUndo.at(-1)?.seq ?? 0;
  if (seq > (state.undoDelete?.seq ?? state.past.at(-1)?.seq ?? 0)) return undoAnnotations();
  return state.undoDelete ? undoDelete() : travel("past", "future");
}
export function redoLast() {
  commitAnnotations();
  return (state.noteRedo.at(-1)?.seq ?? 0) > (state.future.at(-1)?.seq ?? 0)
    ? redoAnnotations() : travel("future", "past");
}

/** What copy takes of the named devices: the devices (a home router with its parts), the cables among them and their places. */
function copied(names) {
  const spec = backend.exportSpec(), groups = names.map(name => caseOf(name).map(part => spec.nodes.find(n => n.name === part)));
  if (!names.length || groups.flat().some(n => !n)) return null;
  const parts = groups.flat().map(n => n.name), inside = ends => ends.every(end => parts.includes(end.split(":")[0]));
  return structuredClone({groups, links: spec.links.filter(l => inside(l.slice(0, 2))), consoles: (spec.consoles || []).filter(inside),
    pos: Object.fromEntries(parts.map(n => [n, state.pos[n]]))});
}
export function copyDevice() {
  const clip = copied(selection());
  if (clip) clipboard = clip;
  return !!clip;
}
export const pasteDevice = () => !!clipboard && paste(clipboard);
export function cutDevice() {
  if (!copyDevice()) return false;
  clipboard.cut = true;
  deleteNodes(selection());
  return true;
}
/** A second copy of the selection; what was copied before stays on the clipboard. */
export function duplicateDevice() {
  const clip = copied(selection());
  return !!clip && paste(clip);
}
/** Where several copies go: the same arrangement, moved to the nearest place where none lies on another device (below them all if the canvas is full). */
function freeShift(places) {
  if (!Object.keys(state.pos).length || !places.length) return [0, 0];
  const taken = Object.values(state.pos), clear = ([dx, dy]) => places.every(p => taken.every(q => Math.hypot(p.x + dx - q.x, p.y + dy - q.y) >= 90));
  const inside = ([dx, dy]) => places.every(p => p.x + dx >= 30 && p.x + dx <= 870 && p.y + dy >= 30 && p.y + dy <= 530);
  const shifts = [];
  for (let dx = -810; dx <= 810; dx += 90) for (let dy = -450; dy <= 450; dy += 90) shifts.push([dx, dy]);
  shifts.sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
  return shifts.find(s => inside(s) && clear(s)) ?? [0, Math.max(...taken.map(q => q.y)) + 100 - Math.min(...places.map(p => p.y))];
}
/** A node and the copies of it that are saved on the device. */
const versions = n => [n, n.startupConfig?.node, n.configOld?.node].filter(Boolean);
/** Forget the MAC addresses, so that the device gets new ones. */
function forgetHardware(saved) {
  delete saved.mac;
  delete saved.macs;
  if (saved.stp) delete saved.stp.mac;
}
function paste(clip) {
  const spec = structuredClone(state.spec), {groups, links, consoles, pos} = structuredClone(clip);
  const rename = new Map(), names = [];
  // A device that was cut comes back as it was while its name is free; an address another device holds is replaced.
  // These go in first, so that no copy below takes one of their names.
  const moving = clip.cut ? groups.filter(group => group.every(n => !spec.nodes.some(other => other.name === n.name))) : [];
  const inUse = storedMacs(spec.nodes);
  for (const group of moving) {
    if ([...storedMacs(group)].some(mac => inUse.has(mac))) for (const n of group) for (const saved of versions(n)) forgetHardware(saved);
    spec.nodes.push(...group);
  }
  for (const nodes of groups) {
    if (moving.includes(nodes)) {
      names.push(nodes[0].name);
      for (const n of nodes) rename.set(n.name, n.name);
      continue;
    }
    const source = nodes[0];
    let name = ed.freeName(spec, source.kind, source.model);
    if (nodes.length > 1) {
      let i = 1;
      while (Object.values(homeRouterParts("WRT"+i)).some(part => spec.nodes.some(n => n.name === part))) i++;
      name = "WRT"+i;
    }
    const own = nodes.length > 1 ? Object.values(homeRouterParts(name)) : [name];
    names.push(name);
    for (const [i, n] of nodes.entries()) {
      const was = n.name, host = n.hostname;
      rename.set(was, own[i]);
      n.name = own[i];
      const taken = value => spec.nodes.some(other => other.hostname === value || other.name === value);
      if (host === was) n.hostname = n.name;
      else if (host && !/^(router|switch)$/i.test(host)) for (let suffix = 2; taken(n.hostname);) n.hostname = host + "-" + suffix++;
      // A restart boots the saved configuration, so that carries the copy's names too and none of the original's addresses.
      for (const saved of versions(n)) {
        if (saved !== n) {
          if (host !== undefined && saved.hostname === host) saved.hostname = n.hostname;
          if (saved.name === was) saved.name = n.name;
        }
        forgetHardware(saved);
      }
      spec.nodes.push(n);
    }
  }
  for (const l of links) {
    for (const i of [0,1]) l[i] = l[i].replace(/^[^:]+/, old => rename.get(old));
    spec.links.push(l);
  }
  if (consoles.length) spec.consoles = [...(spec.consoles || []), ...consoles.map(c => c.map(n => rename.get(n)))];
  const oldPos = state.pos, from = Object.entries(pos).filter(([, p]) => p);
  if (names.length > 1) {   // one device goes to the next free spot, as a new one does
    const [dx, dy] = freeShift(from.map(([, p]) => p));
    const finite = (value, otherwise) => Number.isFinite(value) ? value : otherwise;
    set({pos: {...state.pos, ...Object.fromEntries(from.map(([n, p]) => [rename.get(n), {x: finite(p.x + dx, p.x), y: finite(p.y + dy, p.y)}]))}});
  }
  if (!edit(spec, state.actions, true)) {
    set({pos: oldPos});
    // A switch without a model has a port only while a cable is in it, so settings for its ports cannot go on a copy.
    if (state.errors.some(e => /no cable|physical port/.test(e))) showErrors([clip.groups.length > 1 ? "These devices cannot be copied: some have port settings that need their cables." : `${clip.groups[0][0].name} cannot be copied: it has port settings that need its cables.`]);
    return false;
  }
  set({selected: names[0], also: names.slice(1), selCable: null, selNote: null, tool: "select", placementFocus: {name: names[0], pasted: true}, ...reset()});
  return true;
}

export function moveNode(name, p, save = true) {
  const origin = state.pos[name], pos = {...state.pos};
  if (!origin || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
  const group = selection();
  for (const device of group.includes(name) ? group : [name]) {
    const at = pos[device];
    const next = device === name ? p : {x: at.x + (p.x - origin.x), y: at.y + (p.y - origin.y)};
    if (!Number.isFinite(next.x) || !Number.isFinite(next.y)) return;
    for (const part of caseOf(device)) pos[part] = next;
  }
  set({dragging: !save, pos, savedPositions: true});   // someone has arranged this map: a close pair is their choice (layout.js labelRoom)
  live.setLayout(radioLayout(state.pos));
  if (save) saveLayout();
}

/** Apply an edited spec if the spec validator accepts it; otherwise show why and change nothing. Actions that no longer fit are dropped. */
// The run keeps a record of every action it started, so frame numbers stay as they were. The list shows the records of actions the
// project still has: a deleted device's go at once, and Undo brings them back. A rename and a new start time replace an action's
// object, which still means the same action (live/identity.js).
export const listedActions = S => {
  const kept = new Set(S.actions.map(actionId));
  return S.sim?.actions.filter(r => kept.has(actionId(r.action))) || [];
};
/** The number every list shows for a run's record: its action's place among the project's actions, as in Start times. Null for one
 *  that is no longer there (its frames stay). */
export function actionNumber(S, record) {
  const i = S.actions.findIndex(a => actionId(a) === actionId(record.action));
  return i < 0 ? null : i + 1;
}

export function edit(spec, actions = state.actions, keepSessions = false, cut) {
  const v = validateSpec(spec);
  if (!v.ok) { showErrors(v.errors.map(e => editProblem(e, spec))); return false; }
  const kept = actions.filter(a => fits(a, spec)), dropped = actions.length - kept.length;
  keepLabsOwn(state.spec, spec);
  showErrors(notices(spec, v.warnings.filter(w => !w.onOpen), editProblem).filter(n => !labsOwn.has(n.cable)).map(n => n.text).concat(dropped ? [`${dropped} action(s) no longer fit this network and were removed`] : []));
  let pos = {}; for (const n of spec.nodes) pos[n.name] = state.pos[n.name] || freeSpot();
  pos = snapParts(spec, pos);
  if (!keepSessions) for (const console of state.sessions.values()) disposeConsole(console);
  else for (const [name, console] of state.sessions) if (!spec.nodes.some(n => n.name === name)) { disposeConsole(console); state.sessions.delete(name); }   // a device that was removed takes its console with it
  const old = state.spec, sel = state.selCable;
  for (const n of old?.nodes ?? []) {
    const now = spec.nodes.find(m => m.name === n.name);
    if (!now) backend.forget(n.name);
    else if (JSON.stringify(n.modules) !== JSON.stringify(now.modules)) backend.forgetSaved(n.name);
  }
  set({pos, spec, actions: kept, cut: cut || remapCut(old, spec, state.cut), pending: null, picker: null, serialAsk: null, selCable: remapSel(old, spec, sel), selected: spec.nodes.some(n => n.name === state.selected) ? state.selected : null,
    ...(state.followedTest && !kept.some(a => actionId(a) === actionId(state.followedTest.action)) ? {followedTest: null, onlyTest: false} : {}),
    ...(keepSessions ? (state.sessions.has(state.console) ? {} : {console: null}) : {sessions: new Map(), console: null})});
  rememberLayout();
  rerun(); return true;
}

/** The project with `card` in a router's slot. Throws with the reason when it cannot be done. It works on what would be saved, so
 *  the settings from before the first command, which the backend holds, are moved to the new ports with the rest. */
export const moduleChange = (name, slot, card) => fitModule(backend.exportSpec(), name, slot, card, {lines: (saved, port) => portLines(name, saved, port)});
/** The lines of `show running-config`, or of the saved configuration, that are about a port. None when they cannot be printed. */
function portLines(name, saved, port) {
  try {
    const text = saved ? backend.showStartup(name) : {text: runningConfig(backend.getConfig(name), {kind: backend.kind(name), ports: backend.ports(name)})};
    return saved && !text.json ? [] : linesNaming(text.text, port);
  } catch { return []; }
}
/** Fit or remove a module. Consoles stay open, actions stay. */
export const changeModule = (name, slot, card) => edit(moduleChange(name, slot, card), state.actions, true);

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
  const occupied = Object.values(state.pos);
  const isFree = (x, y) => occupied.every(p => Math.hypot(p.x - x, p.y - y) >= 90);
  for (let r = 0; r < 20; r++) for (let a = 0; a < 12; a++) {
    const x = Math.round(450 + r * 40 * Math.cos(a * Math.PI / 6)), y = Math.round(280 + r * 25 * Math.sin(a * Math.PI / 6));
    if (x > 60 && x < 840 && y > 50 && y < 510 && isFree(x, y)) return {x, y};
  }
  // A full canvas can grow instead of placing another device on top of an existing one.
  let x = 850;
  while (!isFree(x, 280)) x += 90;
  return {x, y: 280};
}

/** Choose the model the palette gives new devices of a kind ("S24", "R2" ...; "" for a generic device whose ports appear as it is cabled). */
export const setDeviceModel = (kind, model) => set({models: {...state.models, [kind]: model}});

/** A palette button arms placement: the next click on the map puts the device where it was clicked (Esc cancels). */
export function armPlace(kind, model = state.models[kind], wireless = false) { set({tool: "place", placing: {kind, model, wireless}, selCable: null, selNote: null, ...reset()}); }
/** Put the armed device at the pointer location, or place and focus it at the next free spot. */
export function placeDevice(at) {
  const p = state.placing; if (!p) return null;
  set({tool: "select", placing: null});
  const name = addDevice(p.kind, p.model, at, p.wireless);
  if (name && !at) set({placementFocus: {name}, cableMsg: `${name} placed on the map.`});
  return name;
}
/** One click to a blank project: no devices, no cables, nothing configured. */
export function newBlankProject() {
  replacementRequest++;
  return replaceProject("Start a new project", () => {
    if (!load({version: 1, name: "Untitled", nodes: [], links: []}, [], "Untitled")) return false;
    set({labValue: "", tool: "select", placing: null, cableMsg: "Blank project. Choose a device to add."});
    return true;
  });
}

export function addDevice(kind, model = state.models[kind], at = null, wireless = false) {
  const name = ed.freeName(state.spec, kind, model || undefined), oldPos = state.pos;
  set({pos: {...state.pos, [name]: at ? {x: Math.round(at.x), y: Math.round(at.y)} : freeSpot()}});
  const spec = ed.addNode(state.spec, kind, name, model || undefined, wireless);
  if (kind === "router" || kind === "switch") {
    const index = spec.nodes.length - 1;
    spec.nodes[index] = {...spec.nodes[index], ...factoryNode(spec.nodes[index], spec.links)};
  }
  if (edit(spec, state.actions, true)) {
    set({selected: name, cableMsg: kind === "router"
      ? `${name} starts at factory defaults with its ports shut down (teaching model).`
      : spec.nodes.at(-1).powerAdapter === false ? `${name} takes its power from the cable: connect it to a PoE switch, or plug in its own supply in its Physical tab.`
      : isPlainBox(kind) ? `${name} is on the map. ${kind === "modem" ? "Cable its line to the provider and its Ethernet port to your router." : "It has nothing to set up."}`
      : `${name} starts at factory defaults.`});
    return name;
  }
  set({pos: oldPos}); return null;
}

/** A home wireless router: a router, a four-socket switch and an access point placed side by side (studio/src/homeRouter.js). */
export function addHomeRouter(at = null) {
  if (!state.spec) return null;
  const used = new Set(state.spec.nodes.map(n => n.name));
  let i = 1; while (Object.values(homeRouterParts("WRT" + i)).some(n => used.has(n))) i++;
  const name = "WRT" + i, part = newHomeRouter(name), p = homeRouterParts(name), base = at ? {x: Math.round(at.x), y: Math.round(at.y)} : freeSpot();
  const oldPos = state.pos;
  set({pos: {...state.pos, [p.router]: base, [p.lan]: base, [p.ap]: base}});
  if (edit({...state.spec, nodes: [...state.spec.nodes, ...part.nodes], links: [...state.spec.links, ...part.links]}, state.actions, true)) {
    set({selected: name, cableMsg: `${name} placed: WAN port GigabitEthernet0/0, LAN sockets on ${p.lan}.`});
    return name;
  }
  set({pos: oldPos}); return null;
}
/** Apply the home router setup page. Returns an error message, or "" when the settings were applied. */
export function setHomeRouterSetup(name, setup) {
  const next = applySetup(state.spec, name, setup), v = validateSpec(next);
  if (!v.ok) return editProblem(v.errors[0], next);
  return edit(next, state.actions, true) ? "" : "These settings were not accepted.";
}

function applyDelete(spec, actions, label) {
  commitAnnotations();
  const undoDelete = {spec: backend.exportSpec(), actions: state.actions, pos: state.pos, cut: state.cut, seq: ++changeSeq};
  if (edit(spec, actions, true)) {
    const lost = undoDelete.actions.length - state.actions.length;
    const notice = lost ? ` Removed ${lost} ${lost === 1 ? "action" : "actions"} too. Undo restores everything.` : "";
    set({undoDelete, deleteMsg: `${label} deleted.${notice}`});
  }
}
export function deleteLink(i) {
  if (state.spec.links[i]) applyDelete(ed.removeLink(state.spec, i), state.actions, "Cable");
}
export function deleteConsole(i) {
  if (state.spec.consoles?.[i]) applyDelete(ed.removeConsole(state.spec, i), state.actions, "Console cable");
}
export function undoDelete() {
  const undo = state.undoDelete;
  if (!undo) return false;
  if (!travel("past", "future", undo)) return false;
  set({deleteMsg: undo.done ?? "Deletion undone."});
  return true;
}

// ---------------------------------------------------------------- cable mode: palette, port picker, rubber band, cable selection
// A cable is only ever made, changed or removed by an explicit choice: a click on a device in cable mode opens its port picker,
// a click on a cable selects it. Nothing here moves another cable or changes a port the user did not pick.

const say = cableMsg => set({cableMsg});
const reset = () => ({pending: null, picker: null, serialAsk: null, cableMsg: ""});

/** The palette: pick a cable type and enter cable mode (Esc leaves it). */
export function chooseCable(type) { commitAnnotations(); set({tool: "cable", cableType: cableInfo(type).id, selCable: null, selNote: null, ...reset()}); }
export const cancelCable = () => set({tool: "select", placing: null, ...reset()});
export const setTool = t => { commitAnnotations(); set({tool: t, placing: null, ...reset(), ...(t === "delete" ? {selCable: null, selNote: null} : {})}); };
export const closePicker = () => set({picker: null, serialAsk: null});
/** Escape, one layer at a time: an open picker or serial question, then cable mode, then a selected cable. True when it did something. */
export function escape() {
  if (state.picker || state.serialAsk) { closePicker(); return true; }
  if (state.tool === "note" || state.tool === "cable" || state.tool === "place") { cancelCable(); return true; }
  if (state.selCable) { set({selCable: null}); return true; }
  return false;
}

export const deleteNode = name => deleteNodes([name]);
/** Delete several devices as one step. */
export function deleteNodes(names) {
  const there = names.filter(node);
  if (!there.length) return;
  let r = {spec: state.spec, actions: state.actions};
  for (const name of there) r = ed.removeNode(r.spec, name, r.actions);
  applyDelete(r.spec, r.actions, there.length > 1 ? `${there.length} devices` : there[0]);
}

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

/** Choose the DCE end and optionally configure its clock. */
export function confirmSerial(dce, clock = "") {
  const q = state.serialAsk; if (!q) return;
  const d = dce === "b" ? q.b : q.a, n = node(d.node);
  const rate = n.clockRate?.[d.port] || !clock.trim() ? undefined : Number(clock);
  if (rate !== undefined && !(Number.isInteger(rate) && rate > 0)) return say("Enter a whole number of bits per second, or leave the clock rate blank.");
  connect(q.a, q.b, {cable: "serial", dce: `${d.node}:${d.port}`, clockRate: rate});
}

/** Make the link. Ports left out (Auto) are the next free ones. Stays in cable mode, ready for the next cable. */
function connect(a, b, opts) {
  try {
    const spec = ed.addLink(state.spec, a.node, b.node, a.port, b.port, opts);
    if (!edit(spec, state.actions, true)) return set(reset());   // a cable plugged in: the consoles stay open
    const l = state.spec.links[state.spec.links.length - 1], c = linkCable(l);
    set({cableMsg: `Cable attached from ${l[0]} to ${l[1]}` + (c !== "auto" ? ` (${cableInfo(c).label.toLowerCase()})` : "") + ". Pick the next device, or press Esc."});
  } catch (e) { showErrors([e.message]); set(reset()); }
}
function connectConsole(a, b) {
  try {
    if (!edit(ed.addConsole(state.spec, a, b))) return set(reset());
    const c = state.spec.consoles[state.spec.consoles.length - 1];
    set({cableMsg: `Console cable from ${c[0]} to ${c[1]}. Open ${c[0]}'s Desktop and choose Terminal.`});
  } catch (e) { showErrors([e.message]); set(reset()); }
}

export const selectCable = sel => { commitAnnotations(); set({selCable: sel, selected: null, selNote: null}); };
export const clearCable = () => state.selCable && set({selCable: null});
/** Change the type of one cable (its ports stay). Serial makes its first end the DCE. */
export function changeCable(i, type) {
  try { edit(ed.setCable(state.spec, i, type), state.actions, true); } catch (e) { showErrors([e.message]); }
}

export function toolHint(S) {
  if (S.tool === "note") return "Click the map where the note goes, or press + Note again (Esc cancels)";
  if (S.tool === "delete") return "Click a cable or a device to delete it";
  if (S.tool === "place" && S.placing) return `Click the map where the ${S.placing.kind} goes (Esc cancels)`;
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
      const pos = Object.fromEntries(r.spec.nodes.map((x, i) => [x.name, state.pos[state.spec.nodes[i].name]]).filter(([, at]) => at));   // a home router renames its parts too
      set({pos: {...state.pos, ...pos}, selected: name});
      r.actions.forEach((a, i) => sameAction(a, state.actions[i]));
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

/**
 * The console's view of a device: the engine's own full state (cli/src/backends/engine.js stateOf: routes with distances, OSPF, RIP,
 * NAT, LLDP, LACP, snooping, IPv6, SVI routes, ARP, NTP and syslog) for the frame being shown, or for the network at rest when no
 * frame is selected. It is the same moment the device panel reads, so `show` and the panel always agree.
 */
export function cliState(dev) {
  try { return JSON.parse(JSON.stringify(backend.state(dev) || {})); } catch { return {}; }   // the live network, now: a plain copy, the engine keeps editing its tables
}

/** What a monitoring server has gathered and what a computer's traffic streams have sent, on the running network. */
export function monitoringState(name) {
  const node = live.net?.node(name), stack = node?.l3 || node, data = stack?.monitorData;
  const traps = {};
  if (stack) for (const address of Object.keys(data?.devices || {})) { const t = lastTrap(stack, address); if (t) traps[address] = `${trapText(t)}, at ${Math.round(t.t)} s`; }
  return {data, traps, top: stack?.flowData?.top, sent: stack?.trafficSent, received: stack?.groupReceived};
}
/** Save the recorded frames as a capture file for Wireshark: the chosen cable's, or every cable's (a frame once per cable it crossed). */
export function saveCapture() {
  if (!state.sim) return;
  const chosen = state.sim.steps.filter(st => shown(state, st) && (state.selCable === null || st.link === state.selCable));
  const made = pcapFile(chosen.map(st => ({t: st.t, frame: st.wire ?? st.frame}))), {bytes, written} = made;
  const left = leftOut(made, "To save a serial line, click its cable and use Save this cable's capture.");
  download(`${fileBase()}.pcap`, bytes, "application/vnd.tcpdump.pcap");
  set({captureMsg: `Capture saved: ${written} frame${written === 1 ? "" : "s"}.${left ? ` ${left}` : ""}`});
}
/** What `aaa accounting` has sent to a server device on the running network. */
export const accountingRecords = name => [...(live.net?.node(name)?.accountingLog || [])];
/** Wired 802.1X as the running network has it: the devices on a switch's ports, and how a PC's own authentication stands. */
export const authSessions = name => live.net?.node(name)?.dot1x?.sessions() ?? [];
export const supplicantStatus = name => live.net?.node(name)?.supplicant?.status() ?? "idle";

const backend = engineBackend({
  spec: () => state.spec,
  logbus: live.bus,   // event and debug messages of the running network reach every console that is open on the device
  /** Keep a changed spec if it is still valid, and apply it to the running network at once: the changed device restarts its protocols, nothing else is rebuilt. */
  setSpec(spec) {
    const v = validateSpec(spec); if (!v.ok) return v.errors.map(e => `${e.path}: ${e.message}`);
    set({spec});
    try { live.setScript(state.actions); const r = live.reconcile(state.spec, state.cut); if (r.rebuilt) { set({step: -1, inspect: null, followedTest: null, onlyTest: false}); if (state.mode === "realtime") live.start(); } } catch (e) { return [String(e.message || e)]; }
    return [];
  },
  /** VLANs that switches learned by VTP: kept like any change of the project, but no step of the student's. The present undo point takes
   *  them in, so that Undo goes past them and gives every switch of the domain its earlier VLANs together. */
  setLearned(spec, names) {
    const clean = !loading && projectToFile(currentProject()) === savedProject;
    const failed = this.setSpec(spec);
    if (failed.length || loading) return failed;
    const now = new Map(state.spec.nodes.map(n => [n.name, n]));
    const take = n => {
      const {vtp, vlanDb, vlanDatDeleted} = now.get(n.name), next = {...n, vtp};
      if (!vlanDatDeleted) delete next.vlanDatDeleted;   // what was learned wrote the file again
      if (vlanDb) { next.vlanDb = vlanDb; delete next.vlanNames; delete next.vlanIds; }
      return next;
    };
    if (checkpoint) checkpoint = {...checkpoint, spec: {...checkpoint.spec, nodes: checkpoint.spec.nodes.map(n => names.includes(n.name) && now.has(n.name) ? take(n) : n)}};
    if (clean) savedProject = projectToFile(currentProject());   // opening a project and letting it run changes nothing the student did
    learned = true;
    return [];
  },
  get cut() { return state.cut; },
  setCut(c) { set({cut: new Set(c)}); try { live.reconcile(state.spec, state.cut); } catch { /* shown by the next rerun */ } },   // a shutdown is not a cut: it is saved in the spec (spec.shutdown) and drawn from there
  /** The console, the Config tab, the inspector and the Desktop all read and write this one network. */
  network: () => live.net,
  onFileTransfer: () => live.publish(),
  /** Simulation mode: a console ping or traceroute does not block. Each echo request is put on the paused network like Add PDU (one action each, as the blocking path adds one per request);
   *  its answer or timeout reaches `onEnd` as the learner steps Forward or the clock runs, and the console prints it then. */
  // In a broadcast storm each request costs seconds, so there too the console takes them one at a time and the page gets its turn between them.
  streaming: () => !!live.net && (state.mode === "sim" || hasLoop(live.net)),
  stream(action, onEnd) {
    if (state.mode !== "sim") {
      const timer = setTimeout(() => {
        stormProbes.delete(timer);
        let result;
        try { result = runNow(action); } catch (e) { result = {ok: false, error: e.message}; }
        onEnd(result);
      });
      stormProbes.add(timer);
      return {cancel() { clearTimeout(timer); stormProbes.delete(timer); return true; }};
    }
    const v = validateActions([action], state.spec);
    if (!v.ok) throw new Error(v.errors[0].message);
    if (!canPause(action)) throw new Error(`${action.do} to ${action.dst} cannot be a paused PDU`);
    set({actions: [...state.actions, action]}); live.setScript(state.actions);
    let rec;
    try { rec = live.inject(action, r => onEnd(r.result)); }
    catch (e) { set({actions: state.actions.slice(0, -1)}); throw e; }
    syncLive(true); autosave({burst: true});
    const a = live.actions.at(-1);
    if (a && a.last >= a.first && !state.follow) goto(a.first);
    // Ctrl-Shift-6 or Stop: the probe still in flight is taken out of the actions list (it would otherwise stay as an action that finishes silently), and its later frames belong to no action
    return {cancel() {
      if (!rec.pending || !live.cancel(rec)) return false;
      set({actions: state.actions.filter(x => x !== action)}); live.setScript(state.actions); syncLive(true); autosave({burst: true}); return true;
    }};
  },
  /** ping / traceroute from the console: runs on the live network and is added to the actions, so its frames play like any other. */
  run: action => runNow(action),
});
function runNow(action) {
  set({actions: [...state.actions, action]}); live.setScript(state.actions);
  const result = live.run(action);
  autosave({burst: true});
  const a = live.actions.at(-1);
  if (a && a.last >= a.first && !state.follow) goto(a.first);
  return result;
}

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
/** The tab a new device window shows: the one asked for, else the Phone tab of an IP phone, else Physical. */
export const startTab = (n, asked, tabs) => tabs.includes(asked) ? asked : n.model === "IP-PHONE" ? "Phone" : "Physical";
/** Open the main controls for the selected device. */
export function openDeviceDefault(name) {
  const n = node(name); if (!n) return;
  set({selected: name});
  if (n.model === "IP-PHONE") return openDeviceWindow(name);   // no tab asked for: it starts on Phone, and a window already open keeps its tab
  const preferred = isPlainBox(n.kind) ? "Physical" : {WLC: "Wireless", LAP: "Controller", AP: "Physical"}[n.model];
  openDeviceWindow(name, isHomeRouter(state.spec, name) ? "Physical" :
    preferred ?? (n.kind === "router" || n.kind === "switch" ? "CLI" : "Desktop"));
}
export function closeDeviceWindow(name) {
  set({deviceWindows: state.deviceWindows.filter(w => w.name !== name)});
}
// A load starts a new workspace. An inspector rename preserves node order.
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
export function deviceCli(name, options) {
  const cli = createSession(backend, name, options), exec = cli.exec;
  cli.exec = (...line) => live.outside(() => exec.apply(cli, line));
  return cli;
}
/** Event and debug messages go to the console log as they happen. The console's input line is separate from its log, so a message never lands in the middle of what is being typed (what `logging synchronous` does on a terminal). */
function listenConsole(c) { c.cli.onMessage(m => { c.log += m.text + "\n"; touch(); }); }
export function runApplication(name, action) {
  try { return shownResult(live.outside(() => backend.application(name, action))); }
  catch (e) { return {ok: false, error: e.message}; }
}

export const runDeviceAction = (name, action) => shownResult(live.outside(() => backend.run(name, action)));
/** These two only feed what the windows show: an error arrives in words. */
const shownResult = r => r?.error ? {...r, error: ftpDataFailed(r) ? FTP_DATA_FAILED : errorWords(r.error)} : r;
/**
 * Send configuration to a device through its CLI, as a student would type it. All or nothing: when a command is refused, the commands that came
 * before it are undone too (the network goes back to how it was), so a form never leaves half of its change behind.
 * Returns {sent, error}; `sent` is what was typed (up to and including the refused line).
 */
export function configureDevice(name, commands) {
  const cli = deviceCli(name), sent = [], before = {spec: state.spec, cut: state.cut}, undo = beforeLoss();
  let changed = false;
  const notes = [];   // what the device said about a command it accepted
  try {
    for (const line of ["enable", "configure terminal", ...commands, "end"]) {
      if (cli.authenticating) return {sent, error: "Sign in through the device console to configure this device."};
      sent.push(line);
      const r = cli.exec(line);
      if (/^%/m.test(r.output)) {
        if (state.spec !== before.spec || state.cut !== before.cut) { set({spec: before.spec, cut: before.cut}); rerun(false); }
        return {sent, error: r.output + (sent.length > 3 ? "\nNothing was changed." : "")};
      }
      if (r.changed === "spec" || r.changed === "cut") { changed = true; rerun(false); }
      if (r.output && commands.includes(line)) notes.push(r.output);
    }
    if (changed) { autosave(); offerRewire(undo); }
    return {sent, error: "", note: notes.join("\n")};
  } finally { cli.close(); }
}

/** Does this device's CLI know a command? Asks the CLI's own help, so a control can be offered (or refused with a reason) without sending anything.
 *  `token` also has to appear in the help (an option such as "/renew"). */
export function cliSupports(name, prefix, {config = false, token = ""} = {}) {
  const cli = deviceCli(name);
  try {
    if (cli.authenticating) return false;
    if (config) { cli.exec("enable"); cli.exec("configure terminal"); }
    const text = cli.help(prefix + " ?");
    return !!text && !/^%/.test(text.trim()) && (!token || text.includes(token));
  } catch { return false; } finally { cli.close(); }
}

/** Run one line in a device's CLI without opening a console tab; returns what it printed. Used by the Desktop's tools (Command Prompt, DHCP, DNS). */
export function runCli(name, line) {
  const cli = deviceCli(name);
  try {
    if (cli.authenticating) return {output: "Sign in through the device console first.", ok: false};
    const r = cli.exec(line);
    if (r.changed === "spec" || r.changed === "cut") { rerun(); autosave(); }
    return {output: r.output || "", ok: !/^%|Unknown word/m.test(r.output || ""), changed: r.changed};
  } finally { cli.close(); }
}

/** A computer's files by name: text, or for a fetched file that is not text, its bytes or size. */
export const pcFilesOf = name => { try { return live.outside(() => backend.readPcFiles(name)); } catch { return {}; } };
/** Both return why it could not be done, or "". */
function changePcFiles(change) {
  try { live.outside(change); } catch (e) { return e.message; }
  rerun(); autosave();
  return "";
}
export const savePcFile = (name, file, text) => changePcFiles(() => backend.writePcFile(name, file, text));
export const deletePcFile = (name, file) => changePcFiles(() => backend.movePcFile(name, file));

/** What a device serves, read from the CLI's own model (the same one `show running-config` prints). Pool names are the CLI's: the first pool serves the device's own LAN. */
export function servicesOf(name) {
  const m = backend.getConfig(name), s = M.services(m) || {};
  const pools = Object.entries((s["dhcp-server"] || {}).pools || {}).map(([pool, p], i) => ({name: pool, first: i === 0, range: p.range || null, netmask: p.netmask || null,
    router: p["default-router"] || null, dns: p["dns-server"] || null, lease: p.lease ?? null}));
  const relay = {};
  for (const [iface, r] of Object.entries(M.relayInterfaces(m))) if ((r.config["helper-address"] || []).length) relay[iface] = [...r.config["helper-address"]];
  const dhcp6 = node(name)?.kind === "router" ? {
    routing: m.ipv6UnicastRouting === true,
    pools: Object.entries(s.dhcp6Pools || {}).map(([pool, p]) => ({name: pool, prefix: p.prefix || null, dns: p.dns || null, domain: p.domain || null})),
    ports: Object.entries(M.interfaces(m)).filter(([port, i]) => !/^(Loopback|Tunnel|Null)/.test(port) && !M.switchedVlan(i, false)).map(([port, i]) => {
      const a = M.addressesOf6(i)[0], ra = M.raOf(i), serves = i["openpacketrouter:dhcp6"];
      return {name: port, address: a ? `${a.ip}/${a.prefixLength}` : null, managed: !!ra?.managed, other: !!ra?.other,
        serves: !serves ? null : serves.mode === "relay" ? {mode: "relay", destination: serves.destination, out: serves.out || null} : {...serves}};
    }),
  } : null;
  return {dhcp6, pools, excluded: (s.dhcpExcluded || []).map(x => [...x]), dnsOn: !!(s.dns && s.dns.enabled), hosts: {...((s.dns && s.dns.hosts) || {})}, records: [...((s.dns && s.dns.records) || [])], tcp: {...(s.tcp || {})},
    http: {...(s.http || {})}, certificate: s.certificate, tftp: s.tftp, ftp: s.ftp, ftpFileNames: s.ftp ? backend.ftpFileNames(name) : [], mail: s.mail, ntp: s.ntp || 0, syslog: !!s.syslog, relay, monitor: s.monitor, netflow: s.netflow, traffic: s.traffic, multicast: s.multicast};
}

function disposeConsole(c) {
  c.cli.close();
  clearTimeout(c.idleTimer);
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
/** Add to a console's log without reading it out: the greeting, and the line the person typed themselves. */
function addQuietly(c, text) { c.quiet = true; c.log += text; c.quiet = false; }
function greet(c) { if (c.cli.greeting) addQuietly(c, c.cli.greeting + "\n"); }
/** Is this device's console on screen: the console window on its tab, or a device window showing it? */
const consoleShown = name => () => state.console === name ||
  [...globalThis.document?.querySelectorAll("[data-session]") ?? []].some(e => e.dataset.session === name && e.getClientRects().length > 0);
/** The console's log. While the last line came from the Command Prompt, what is added belongs to that window too, also the replies
 *  that arrive later (a ping over telnet). */
function keepLog(c, name) {
  let log = "";
  c.promptText = "";
  Object.defineProperty(c, "log", {enumerable: true, get: () => log, set: text => {
    const added = text.slice(log.length);
    if (c.atPrompt) c.promptText += added;
    if (!c.quiet) announce(added, consoleShown(name));
    log = text;
  }});
}
export function windowConsole(name) {
  if (!state.sessions.has(name)) {
    const c = {cli: deviceCli(name, {console: true}), at: 0};
    keepLog(c, name);
    listenConsole(c);
    greet(c);
    state.sessions.set(name, c);
    armConsoleIdle(c);
  }
  return state.sessions.get(name);
}
export function openConsole(name) {
  if (isPlainBox(node(name)?.kind)) { set({selected: name}); return openDeviceWindow(name, "Physical"); }   // a hub has no console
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

/** `terminal length N` (N > 0) cuts a long output into screens of N lines with a --More-- prompt: Enter or space shows the next screen, q stops. */
function pageOut(c, text) {
  const t = c.cli.terminal, lines = wrapText(text, t.width).split("\n");
  if (!(t.length > 0) || lines.length < t.length) { c.log += text + "\n"; return; }
  c.more = {lines, at: 0, length: t.length};
  showPage(c);
}
function showPage(c) {
  const m = c.more, n = Math.min(m.length - 1, m.lines.length - m.at);
  c.log += m.lines.slice(m.at, m.at + n).join("\n") + "\n"; m.at += n;
  if (m.at >= m.lines.length) c.more = null;
}
function moreKey(c, line) { if (line.trim().toLowerCase() === "q") c.more = null; else showPage(c); }
/** What the console input shows in front of it: the --More-- prompt of a paged output, else the CLI prompt. */
export const consolePrompt = c => c ? (c.more ? " --More-- " : c.cli.prompt()) : "";
/** Enter on a console line: run it, log it, and re-run the network when it changed the spec or a cable. */
export function consoleEnter(line, name = state.console, fromPrompt = false) {
  const result = enterLine(line, name, fromPrompt), c = state.sessions.get(name);
  // A question (a password, [yes/no], --More--) stands in the prompt, not in the output: say it. An ordinary prompt is not news.
  if (c && !c.cli.closed && !c.cli.busy && !/([>#$]|^switch:)\s*$/.test(consolePrompt(c))) announce(consolePrompt(c).trim(), consoleShown(name));
  return result;
}
function enterLine(line, name, fromPrompt) {
  const c = state.sessions.get(name); if (!c) return;
  if (c.cli.closed) {
    c.atPrompt = fromPrompt;
    c.cli = deviceCli(name, {console: true}); listenConsole(c);
    greet(c); armConsoleIdle(c); touch();
    return;
  }
  if (c.cli.busy) return;   // a ping or traceroute is running: the console takes no lines (nothing is run or echoed); Ctrl-Shift-6 stops it
  c.atPrompt = fromPrompt;
  if (c.more) { moreKey(c, line); touch(); return; }
  // Away from ftp's and nslookup's prompts (however one ended), whatever a Console line opens belongs to the Console.
  if (!fromPrompt && !c.cli.atClientPrompt) c.held = false;
  addQuietly(c, `${c.cli.prompt()}${c.cli.hiddenInput ? "" : line}\n`);
  const device = c.cli.device;
  // the line may restart the device (the answer to reload's questions, or the power switch): keep what it held, for Undo
  const losing = (c.cli.authenticating || /^\s*power\s+off\s*$/i.test(line)) && managed(device) && backend.unsaved(device) ? beforeLoss() : null;
  const unwired = state.spec.nodes.some(n => n.model?.startsWith("IOT-")) ? beforeLoss() : null;
  const r = c.cli.exec(line);
  c.at = c.cli.history.length;
  if (r.output) pageOut(c, r.output);
  if (r.changed === "spec" || r.changed === "cut" || r.changed === "reload") rerun();
  if (unwired && r.changed) offerRewire(unwired);
  if (r.changed === "reload" && losing) offerUndo(losing, device, `${device} restarted without its unsaved changes.`, "Undo restart");
  if (c.cli.closed && r.output === "Session closed.") { closeTab(c.cli.rootDevice); return; }
  for (const entry of state.sessions.values()) armConsoleIdle(entry);
  touch();
  return r;
}
/** Bring a console back to the computer's own prompt, from wherever it was left. */
function ownPrompt(c, name) {
  c.atPrompt = false;   // leaving a session opened elsewhere is no part of the Command Prompt
  if (c.cli.closed) consoleEnter("", name);
  while (c.more) showPage(c);
  const left = c.cli.toUserPrompt();
  if (left) c.log += left + "\n";
}
/** A remote login typed at the Command Prompt starts from the PC itself, not from a device the console is still signed in to. */
export function consoleRemote(name, line) {
  const c = windowConsole(name);
  if (c.cli.busy) return {signInFailed: 0};   // the line is not taken, so nothing pasted behind it may run either
  ownPrompt(c, name);
  c.held = true;
  return promptEnter(line, name);
}
/** A PC's Command Prompt hands a line that starts ftp or nslookup to the device's console, which holds their prompts. Null for any other line. */
export function consoleClient(name, line) {
  if (!startsClient(line)) return null;
  const c = windowConsole(name);
  if (c.cli.busy) return {result: {signInFailed: 0}};   // the line is not taken, so nothing pasted behind it may run either
  ownPrompt(c, name);
  c.held = true;
  return {result: promptEnter(line, name)};
}
/** Does the device's Command Prompt show the console's prompt: an ftp or nslookup that was opened from it, for as long as that runs? */
export const promptHeld = name => !!state.sessions.get(name)?.held && atClientPrompt(name);
/** Is this device's console at ftp's or nslookup's own prompt? */
export function atClientPrompt(name) {
  const c = state.sessions.get(name);
  if (!c) return false;
  c.cli.prompt();   // notices a restart
  return c.cli.atClientPrompt;
}
export const promptEnter = (line, name) => consoleEnter(line, name, true);
export const promptLog = name => state.sessions.get(name)?.promptText || "";
/** The Command Prompt is at its own prompt again: it takes what it was answered, and later messages are the console's. */
export function takePromptLog(name) {
  const c = state.sessions.get(name), text = promptLog(name);
  if (c) { c.promptText = ""; c.atPrompt = false; }
  return text;
}
/** Ctrl-Shift-6 (or the Stop button): stop the ping or traceroute holding this console; the partial result is printed and the prompt returns. */
export function consoleAbort(name = state.console) {
  const c = state.sessions.get(name); if (!c || !c.cli.abort()) return false;
  c.more = null;
  touch(); return true;
}
/** Return the completed line and list options in the log when there are several. */
export function consoleComplete(value, name = state.console, fromPrompt = false) {
  const c = state.sessions.get(name); if (!c || c.cli.authenticating || c.more) return value;
  const r = c.cli.complete(value);
  if (r.options.length > 1 && r.line === value) { c.atPrompt = fromPrompt; addQuietly(c, `${c.cli.prompt()}${value}\n`); c.log += `${r.options.join("  ")}\n`; touch(); }
  return r.line;
}
export function consoleHelp(value, name = state.console, fromPrompt = false) {
  const c = state.sessions.get(name); if (!c || c.cli.authenticating || c.cli.closed || c.more) return;
  c.atPrompt = fromPrompt;
  addQuietly(c, `${c.cli.prompt()}${value}?\n`);
  c.log += `${c.cli.help(value + "?")}\n`; touch();
}
/** ↑ / ↓: the history entry to show. */
export function consoleHistory(dir, name = state.console) {
  const c = state.sessions.get(name); if (!c || c.cli.authenticating || c.more) return "";
  const history = c.cli.history;
  c.at = Math.max(0, Math.min(history.length, c.at + dir)); return history[c.at] ?? "";
}
// === end device windows ===
/** Type a guide command into a device's console tab and press Enter. */
export function runInConsole(device, cmd) {
  if (!state.spec || !state.spec.nodes.some(n => n.name === device && !isPlainBox(n.kind))) return false;   // a hub has no console
  openConsole(device); consoleEnter(cmd); return true;
}

// === simulation authoring ====================================================================================================
// "Add PDU" and scheduled events write plain actions (the same objects an actions file holds), so the run, the guide and Save actions all see them.

/** Live IPv4 leases and usable IPv6 addresses. An unscoped link-local target needs an unambiguous directly connected route. */
export function addressesOf(name, S = state, source) {
  if (!S.spec?.nodes.some(n => n.name === name)) return [];
  const device = live.net?.nodes.get(name), n = device?.l3 || device;
  if (!n) return [];
  const addresses = Object.values(n.ifaces).flatMap(i => addressList(i).map(a => ({iface: i.name, ip: a.ip})));
  if (!n.v6) return addresses;
  const from = live.net.nodes.get(source), sender = from?.l3 || from;
  for (const iface of n.v6.ifaceNames()) {
    if (!n.ifaces[iface]) continue;
    const local = n.v6.linkLocal(iface);
    const ips = new Set([...n.v6.addrs.filter(a => a.iface === iface).map(a => a.ip), local]);
    for (const ip of ips) {
      if (!n.v6.usable(iface, ip) || /^ff/i.test(ip)) continue;
      if (/^fe[89ab][0-9a-f]:/i.test(ip)) {
        const route = sender?.v6?.route(ip);
        const srcAddress = sender?.v6?.addrs.find(a => a.iface === route?.iface);
        if (!srcAddress || route.route || sender.ifaces[route.iface]?.peer !== n.ifaces[iface] ||
            !sender.v6.usable(route.iface, srcAddress.ip) || n.v6.route(srcAddress.ip)?.iface !== iface) continue;
      }
      addresses.push({iface, ip});
    }
  }
  return addresses;
}

/** Append an action, run it, and jump to its first frame. Returns true when it was added. */
export function appendAction(action, test = null) {
  const v = validateActions([action], state.spec);
  if (!v.ok) { showErrors(v.errors.map(e => `action ${e.message}`)); return false; }
  showErrors([]);
  // Simulation mode: the PDU is put on the paused network and stays in flight (each Forward moves the whole network one step); its result
  // is recorded when it ends. Realtime runs it to completion at once, as before.
  let record;
  if ((test || state.mode === "sim") && canPause(action)) {
    try { record = live.inject(action); }
    catch (e) { showErrors([String(e.message || e)]); return false; }
    if (test) record.test = test;
    awaited.add(action);
    set({actions: [...state.actions, action]}); live.setScript(state.actions);
    syncLive(true); autosave();
  } else { awaited.add(action); runActionsLive([action]); }
  const a = record || live.actions.at(-1);
  if (a && a.last >= a.first && !state.follow) goto(a.first);
  return true;
}
/** Run injected actions on the live network (no rebuild, no cache flush) and add them to the action list. */
function runActionsLive(list) {
  set({actions: [...state.actions, ...list]}); live.setScript(state.actions);
  for (const a of list) { try { live.run(a); } catch (e) { showErrors([String(e.message || e)]); break; } }
  syncLive(true); autosave();
}

/** "Add PDU": one test packet from a device to an address: ping, udp (a datagram that wants an answer), tcp (a connection) or http (GET over TCP). */
export function addPdu({src, dst, destination, proto, port, path}) {
  if (!src || !dst) { showErrors(["Pick a source device and a destination address."]); return false; }
  const p = Number(port);
  if (proto !== "ping" && !(Number.isInteger(p) && p >= 1 && p <= 65535)) { showErrors(["Port is a whole number from 1 to 65535."]); return false; }
  const action = proto === "ping" ? {do: "ping", src, dst} : proto === "udp" ? {do: "udp", src, dst, port: p}
    : proto === "tcp" ? {do: "tcp", src, dst, port: p} : {do: "tcp", src, dst, port: p, http: path && path.startsWith("/") ? path : "/", ...(proto === "https" ? {tls: true} : {})};
  if (proto !== "ping") return appendAction(action);
  const readyAt = live.testReadyAt(src, destination);
  return appendAction(action, {destination, readyAt});
}

export function startupWait(S, record) {
  const readyAt = record.test?.readyAt;
  if (readyAt == null || !["timeout", "no route"].includes(record.result?.error)) return null;
  return Math.max(0, Math.ceil(readyAt - S.clock.t));
}

export function retryTest(record) {
  const wait = startupWait(state, record);
  if (wait == null) return;
  if (wait) fastForward(wait);
  const {src, dst} = record.action;
  if (addPdu({src, dst, destination: record.test.destination, proto: "ping"}) && state.followedTest === record) {
    const latest = live.actions.findLast(a => a.test);
    toggleTestFollow(latest);
  }
}

/** Set (or clear, with an empty text) the start time `at` of action `k` of the project's script. An action that has not started yet on the running network moves
 *  at once; one that has already run keeps what it did, and the edit applies the next time the lab opens. Returns true when the edit was accepted. */
export function setActionAt(k, text) {
  const a = state.actions[k]; if (!a) return false;
  const t = String(text ?? "").trim(), at = t === "" ? undefined : Number(t);
  if (at !== undefined && !(Number.isFinite(at) && at >= 0)) { showErrors(["Start time is a number of seconds of network time, 0 or more (leave it empty to start after the previous action)."]); return false; }
  const next = {...a}; if (at === undefined) delete next.at; else next.at = at;
  const v = validateActions([next], state.spec);
  if (!v.ok) { showErrors(v.errors.map(e => `action ${e.message}`)); return false; }
  showErrors([]);
  sameAction(next, a);
  set({actions: state.actions.map((x, i) => i === k ? next : x)});
  live.setScript(state.actions); live.updateScript(a, next);
  syncLive(true); autosave();
  return true;
}

/** The Actions hint is about what the project came with: something other than waiting that runs by itself. A student's own tests do not count. */
export const showActionsHint = (S = state) => {
  const came = new Set(S.script.map(actionId));
  return S.actions.some(a => a.do !== "wait" && came.has(actionId(a)));
};

/** The simulated time (s) the last action ended at: where a scheduled event can start from. */
export const lastActionEnd = () => (live.net ? live.net.time : 0);

/** Scheduled events: wait N seconds, or take a cable end down / up at simulated time T (a wait is added to get there). */
export function addEvent({kind, end, at, seconds}) {
  if (kind === "wait") {
    const s = Number(seconds);
    if (!(s > 0 && s <= 3600)) { showErrors(["Wait is a number of seconds above 0 (at most 3600)."]); return false; }
    return appendAction({do: "wait", seconds: s});
  }
  if (!end) { showErrors(["Pick the cable end the event happens on."]); return false; }
  const when = at === "" || at === undefined ? null : Number(at);
  if (when !== null && !(when >= 0)) { showErrors(["Time is a number of seconds from the start of the run."]); return false; }
  const from = lastActionEnd(), list = [];
  if (when !== null && when > from + 1e-9) list.push({do: "wait", seconds: +(when - from).toFixed(3)});
  else if (when !== null && when < from - 1e-9) { showErrors([`t = ${when} s has already passed: the actions before it run until t = ${+from.toFixed(3)} s. Pick a later time, or leave the time empty to act straight after them.`]); return false; }
  list.push({do: "link", end, up: kind === "up"});
  for (const a of list) if (!validateActions([a], state.spec).ok) { showErrors(["That event is not valid for this network."]); return false; }
  showErrors([]);
  awaited.add(list.at(-1));
  runActionsLive(list);
  return true;
}

/** The engine's TCP actions the run has: "Lose one segment" has nothing to act on without one. */
export const hasTcpAction = (S = state) => S.actions.some(a => a.do === "tcp");

/** Change the propagation delay of cable i (ms). */
export function setCableDelay(i, text) {
  try { return edit(ed.setLinkDelay(state.spec, i, Number(text)), state.actions, true); } catch (e) { showErrors([e.message]); return false; }
}

/** Set what cable i says about its run: category, length, fiber type and so on (editor.setCableDetails). */
export function setCableDetails(i, details) {
  try { return edit(ed.setCableDetails(state.spec, i, details), state.actions, true); } catch (e) { showErrors([e.message]); return false; }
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
/** Realtime: the network runs on its own (scaled real time) and the view follows it. Simulation: the SAME network is paused; the learner injects traffic and steps event by event. Nothing is rebuilt or lost by switching. */
export function setMode(mode) {
  if (mode !== "sim" && mode !== "realtime") return;
  stop(); remember("studio-mode", mode); set({mode});
  if (mode === "sim") { live.pause(); set({playing: false, follow: false}); }
  else { live.start(); set({playing: live.running}); }
  syncLive(true);
}
export function setSimInterval(ms) { const v = Math.max(100, Math.min(3000, +ms || 800)); remember("studio-sim-ms", v); set({simMs: v}); }
/** "Inspect PDU" in the Simulation panel: the same inspector as a click on an envelope (state.inspect is {pin} or null, see openInspector). */
export const inspectStep = i => i === null || i === undefined ? closeInspector() : openInspector(i);
/** Show every protocol (on) or none (off): the same `hidden` set the Show checkboxes edit. */
export function setAllFilters(on) {
  const hidden = on ? new Set() : new Set(state.sim ? state.sim.steps.map(st => st.kind) : []);
  set({hidden});
  filtered();
}
/** Jump to the next (dir 1) or previous (dir -1) frame of one protocol; a hidden protocol is shown again first. Returns false when there is none. */
export function jumpToKind(kind, dir = 1) {
  if (!state.sim) return false;
  stop();
  const steps = state.sim.steps;
  for (let i = state.step + dir; i >= 0 && i < steps.length; i += dir) if (steps[i].kind === kind && (state.mode !== "sim" || matchesCapture(state.capture, steps[i])) && (!state.onlyTest || isFollowedFrame(state, steps[i]))) {
    if (state.hidden.has(kind)) { const hidden = new Set(state.hidden); hidden.delete(kind); set({hidden}); autosave({keepDelete: true}); }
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
  migrateAutosave();
  set({examples: list, labSections, autosaves: recoveryEntries()});
  if (location.hash.startsWith(SHARE_PREFIX)) await loadShareHash(location.hash); else await loadExample(list[i], i, true);
  set({ready: true});
  connectDesktop({specJson, getState, newBlankProject, openDesktopProject, saveProject});
  if (state.mode === "realtime") live.start();
}

/** The page's test and scripting seam: window.studio. `S` always reads the current state; assigning to it patches the state. */
export const api = {
  S: new Proxy({}, {get: (_, k) => state[k], set: (_, k, v) => { set({[k]: v}); return true; }, has: (_, k) => k in state, ownKeys: () => Object.keys(state), getOwnPropertyDescriptor: (_, k) => ({value: state[k], enumerable: true, configurable: true})}),
  dumpYaml, edit, moveNode, addDevice, armPlace, placeDevice, newBlankProject, cliSupports, runCli, addPdu, setActionAt, addEvent, configureDevice, servicesOf, cliState, setDeviceModel, setTool, restoreAutosave, shareHash, loadShareHash, specJson, closeTab, consoleAbort, load, rerun, goto, play, stop, setMode, browse, followLive, fastForward, setSpeed, togglePlay, liveNetwork, liveBus, advance: sec => { live.advance(sec); syncLive(true); }, inspectStep, jumpToKind, setAllFilters, setSimInterval, select, selectAll, toggleSelected, toggleCut, chooseCable, cancelCable, toolClick, pickPort, selectCable, changeCable, addAnnotation, selectAnnotation, undoAnnotations, redoAnnotations, deleteLink, deleteNode, deleteConsole, openConsole, runInConsole, openDeviceWindow, closeDeviceWindow, openDeviceDefault,
};

// === map visuals === (PDU inspector state: `inspect` is null when closed, else {pin}: pin is a step index, or null to follow playback)
export const openInspector = pin => set({inspect: {pin: pin === undefined || pin === state.step ? null : pin}});
export const closeInspector = () => set({inspect: null});
export const followInspector = () => set({inspect: {pin: null}});
Object.assign(api, {openInspector, closeInspector});
// === end map visuals ===

// ---------------------------------------------------------------- the power switch
/** A home router is three devices in one case: its switch is for all of them. */
const caseOf = name => isHomeRouter(state.spec, name) ? Object.values(homeRouterParts(name)) : [name];
const managed = name => ["router", "switch"].includes(node(name)?.kind) && !isHomeRouter(state.spec, name);
const beforeLoss = () => ({historySeq: state.past.at(-1)?.seq, spec: backend.exportSpec(), actions: state.actions, pos: state.pos, cut: state.cut});
/** Offer the toolbar's Undo after settings that were never written have been dropped. */
function offerUndo({historySeq, ...before}, device, message, button) {
  // A paste can fold the restart into the preceding commands. Give the restart
  // its own entry so travelling back leaves those commands undoable too.
  const entry = {...before, seq: ++changeSeq};
  const past = state.past.at(-1)?.seq === historySeq ? [...state.past, entry].slice(-NOTE_HISTORY) : state.past;
  set({past, future: [], undoDelete: {...entry, lossSeq: past.at(-1).seq, device, button, done: `${device} has its changes back.`}, deleteMsg: message});
}
/** `elsewhere`: something that happened to the device, not an answer to a line typed at its Command Prompt. */
const consoleNote = (name, text, elsewhere) => { const c = state.sessions.get(name); if (c && elsewhere) c.atPrompt = false; if (c) c.log += `${c.log.endsWith("\n") || !c.log ? "" : "\n"}${text}\n`; };

/** A small device that changed between cable and Wi-Fi changed its port, and may have lost its cable: the toolbar's Undo puts both back. */
function offerRewire(before) {
  const changed = state.spec.nodes.find(n => n.model?.startsWith("IOT-") && before.spec.nodes.some(m => m.name === n.name && (m.wifi === undefined) !== (n.wifi === undefined)));
  if (!changed) return;
  const {name} = changed, unplugged = state.spec.links.length < before.spec.links.length;
  offerUndo(before, name, `${name} now uses ${changed.wifi === undefined ? "its network port" : "Wi-Fi"}${unplugged ? ": its cable was removed" : ""}.`, "Undo");
}

/** The power switch in Studio. A router or switch with unwritten changes asks first. */
export function switchPower(name) {
  const n = node(name);
  if (!n) return;
  if (n.powerOff) return turnOn(name);
  if (managed(name) && backend.unsaved(name)) return set({powerAsk: name});
  turnOff(name, null);
}
/** The answer to that question: "save", "discard" or nothing (leave the power on). */
export function answerPower(choice) {
  const name = state.powerAsk;
  set({powerAsk: null});
  if (!name || !choice) return;
  try {
    if (choice === "save") backend.saveStartup(name);
    turnOff(name, choice === "save" ? null : beforeLoss());
  } catch (e) { showErrors([String(e.message || e)]); }
}
function turnOff(name, before) {
  try { live.outside(() => { for (const part of caseOf(name)) backend.power(part, false); }); }
  catch (e) { return showErrors([String(e.message || e)]); }
  consoleNote(name, `${name} is off.`, true);
  syncLive(true); autosave();
  if (before) offerUndo(before, name, `${name} turned off without its unsaved changes.`, "Undo power off");
  touch();
}
function turnOn(name) {
  try { live.outside(() => { for (const part of caseOf(name)) backend.power(part, true); }); }
  catch (e) { return showErrors([String(e.message || e)]); }
  consoleNote(name, `${name} is starting.${managed(name) ? " To interrupt the start, type break now." : ""}`, true);
  syncLive(true);
  autosave({keepDelete: state.undoDelete?.device === name});   // the Undo for the changes dropped when it went off is still good
  touch();
}

// Single-line paste keeps normal selection editing. A block submits its last line too.
export function pasteCommands(event, clear, name = state.console, local = null, fromPrompt = !!local) {
  const text = event.clipboardData.getData("text/plain");
  if (!/[\r\n]/.test(text)) return;
  event.preventDefault();
  if (!local && state.sessions.get(name)?.cli.busy) return;   // as with typing: a running ping or traceroute takes no lines
  const {value, selectionStart, selectionEnd} = event.currentTarget;
  const lines = (value.slice(0, selectionStart) + text + value.slice(selectionEnd)).split(/\r\n?|\n/);
  if (lines.at(-1) === "") lines.pop();
  clear("");
  let session = state.sessions.get(name);
  const paste = {};
  function drain() { pasted = paste; try { run(); } finally { pasted = null; } }
  function run() {
    while (lines.length) {
      if (!local) {
        if (!session || session !== state.sessions.get(name) || session.cli.closed) return;
        if (session.cli.busy) {
          const resume = subscribe(() => {
            if (session === state.sessions.get(name) && session.cli.busy) return;
            resume();
            queueMicrotask(drain);
          });
          return;
        }
        while (session.more) showPage(session);
      }
      const line = lines.shift();
      let result;
      if (local) {   // a Command Prompt: null when it answered the line itself, else what the console made of it
        const handed = local(line);
        if (handed) { local = null; session = state.sessions.get(name); result = handed.result; }
      } else result = (fromPrompt ? promptEnter : consoleEnter)(line, name);
      // What was pasted behind a sign-in that did not happen may hold the password: none of it runs.
      if (lines.length && result?.signInFailed !== undefined) {
        consoleNote(name, "The rest of the paste was not run.");
        touch();
        return;
      }
    }
  }
  drain();
}
