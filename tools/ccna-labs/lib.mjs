// Shared by tools/gen-ccna-labs.mjs and cli/test/ccna-labs.test.js: load the lab definitions, build the unconfigured
// network, apply the answer through each device's own console, and run the checks the guide lists.
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {createSession} from "../../cli/src/index.js";
import {engineBackend} from "../../cli/src/backends/engine.js";
import {startPdu} from "../../engine/src/pdu.js";
import {factoryNode} from "../../engine/src/management.js";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const COURSES = {
  ITN: "Introduction to Networks",
  SRWE: "Switching, Routing and Wireless Essentials",
  ENSA: "Enterprise Networking, Security and Automation",
  NET: "Computer Networking task list",
};

/** A check that a ping reaches (or does not reach) an address. */
export const ping = (device, to, says = `${to} answers.`) => ({device, command: `ping ${to}`, expect: /[1-9]\d* answered/, says});
export const noPing = (device, to, says = `${to} does not answer.`) => ({device, command: `ping ${to}`, expect: /0 answered/, says});

export async function loadDefs() {
  const dir = path.join(ROOT, "tools/ccna-labs");
  const files = fs.readdirSync(dir).filter(f => /^(itn|srwe|ensa|net)-\d+-.*\.mjs$/.test(f)).sort();
  const defs = [];
  for (const f of files) {
    const def = (await import(path.join(dir, f))).default;
    if (def.id + ".mjs" !== f) throw new Error(`${f}: id must be ${f.replace(/\.mjs$/, "")}`);
    defs.push(def);
  }
  return defs;
}

/** The task list the labs teach (docs/tasks/pa-11.0901.json): {tasks, bySlug}. A lab names the tasks it teaches by slug in `covers`. */
export function loadTasks() {
  const file = JSON.parse(fs.readFileSync(path.join(ROOT, "docs/tasks/pa-11.0901.json"), "utf8"));
  return {...file, bySlug: new Map(file.tasks.map(t => [t.slug, t]))};
}

const starts = new WeakMap();
/**
 * The starting network: devices placed and cabled. Normally nothing is configured. A lab with a `start` ({DEVICE: "lines typed in
 * configuration mode"}) is a broken network: the faults are typed through the devices' own consoles and the result is saved as the
 * spec, so the student opens a network that already has them. The lab's answer is then the set of fixes.
 */
export function startSpec(def) {
  if (starts.has(def)) return structuredClone(starts.get(def));
  const base = {version: 1, name: def.title, about: def.about, nodes: structuredClone(def.nodes), links: structuredClone(def.links), ...(def.walls ? {walls: structuredClone(def.walls)} : {})};
  if (def.start) {
    const backend = engineBackend(base), {refused} = applyConfig(def.start, backend);
    if (refused.length) throw new Error(`${def.id}: the starting configuration was refused:\n${refused.join("\n")}`);
    const done = backend.exportSpec();
    // The export adds a blank startupConfig to every device it changed; a device without one boots with the configuration the spec holds.
    // It also writes down every MAC address; a lab leaves them out, so that they follow the order of its devices (engine/src/macs.js).
    base.nodes = done.nodes.map(({startupConfig, macs, ...n}) => n); base.links = done.links;
  }
  // `named`: devices that open under their own name, so that the prompts are the ones the guide shows. Everything else stays as it
  // leaves the factory: a device with a name of its own no longer gets the factory settings by itself (a router's ports start shut).
  // A device without a hostname shows its own name, so the factory's "Router" or "Switch" is left out.
  base.nodes = base.nodes.map(n => { if (!def.named?.includes(n.name)) return n; const {hostname, ...factory} = factoryNode(n, base.links); return factory; });
  // Studio's "Check my work" and `opr-cli --check` (cli/src/checks.js). In a fault-finding lab they say only done or not yet.
  if (def.practice) base.checks = structuredClone(def.practice).map(c => def.faultFinding ? {...c, quiet: true} : c);
  starts.set(def, base);
  return structuredClone(base);
}

/** answer: {DEVICE: "lines typed in configuration mode"}. Blank lines and lines starting with "!" are ignored. */
export const answerLines = text => text.split("\n").map(l => l.trim()).filter(l => l && !l.startsWith("!"));

export function answerFile(def) {
  const out = def.start
    ? [`! ${def.title}: the fixes for each device.`, ...(def.faults || []).map((f, i) => `! Fault ${i + 1}: ${f}`),
      `! Type these lines in configuration mode (enable, then configure terminal), or paste them into the device console.`,
      ...(def.cableFixes ? ["", "! Cables are changed on the map, not in a console:", ...def.cableFixes.map(f => `! - ${f}`)] : [])]
    : [`! ${def.title}: the finished configuration of each device.`,
      `! Type these lines in configuration mode (enable, then configure terminal), or paste them into the device console.`];
  for (const [device, lines] of Object.entries(def.recover || {})) out.push("", `! First, at the console of ${device} (these are not configuration mode):`, ...lines.map(l => `!   ${l}`));
  for (const [device, text] of Object.entries(def.answer)) out.push("", `! ===== ${device} =====`, ...answerLines(text));
  return out.join("\n") + "\n";
}

/** Type lines into each device's console in configuration mode: {DEVICE: text}. Returns the refused lines (should be empty) and the sessions. */
export function applyConfig(config, backend, sessions = {}) {
  const refused = [];
  for (const [device, text] of Object.entries(config)) {
    const s = sessions[device] ||= createSession(backend, device);
    s.exec("enable"); s.exec("configure terminal");
    for (const line of answerLines(text)) {
      const out = s.exec(line).output;
      if (/^%|\n%/.test(out)) refused.push(`${device}: ${line} -> ${out}`);
    }
    s.exec("end");
  }
  return {refused, sessions};
}

/** What a lab has the student do before the answer can be typed: change cables (`fixedLinks`), or type at a console outside configuration mode
 *  (`recover`: {DEVICE: [lines]}, such as password recovery). Returns the refused lines and the console sessions, to type on in. */
export function prepare(def, backend) {
  backend.recable?.();
  const refused = [], sessions = {};
  for (const [device, lines] of Object.entries(def.recover || {})) {
    const s = sessions[device] = createSession(backend, device, {console: true});
    for (const line of lines) {
      const out = s.exec(line).output;
      if (/^%|\n%/.test(out)) refused.push(`${device}: ${line} -> ${out}`);
    }
  }
  return {refused, sessions};
}

/** Type the answer into every device's console (on a broken-start lab, the fixes). */
export const applyAnswer = (def, backend) => {
  const first = prepare(def, backend), answer = applyConfig(def.answer, backend, first.sessions);
  return {refused: [...first.refused, ...answer.refused], sessions: answer.sessions};
};

/** Run every check in order. Returns [{check, output, ok, prompt}]; `prompt` is what stood before the command. A check with `unplug: "DEVICE:PORT"` pulls that cable first (it stays out for the checks
 *  that follow, until one has `plug`); one with `wait` lets that many seconds pass first; one with `atOnce: [[device, address]...]` first sends those pings at the same instant. */
export function runChecks(def, backend, sessions = {}) {
  const results = [];
  const session = d => { if (!sessions[d]) { sessions[d] = createSession(backend, d); sessions[d].exec("enable"); } return sessions[d]; };
  for (const c of def.checks) {
    const s = session(c.device);
    if (c.unplug) backend.unplugged.add(def.links.findIndex(l => l[0] === c.unplug || l[1] === c.unplug));
    if (c.plug) backend.unplugged.delete(def.links.findIndex(l => l[0] === c.plug || l[1] === c.plug));
    if (c.wait) s.exec(`wait ${c.wait}`);
    if (c.atOnce) {
      const net = backend.network();
      for (const [src, dst] of c.atOnce) startPdu(net, {do: "ping", src, dst}, () => {});
      net.run(net.time + 3);
    }
    const prompt = s.prompt();
    const output = s.exec(c.command).output;
    const patterns = [].concat(c.expect);
    const ok = patterns.every(p => p instanceof RegExp ? p.test(output) : output.includes(p)) && !(c.reject && [].concat(c.reject).some(p => p instanceof RegExp ? p.test(output) : output.includes(p)));
    results.push({check: c, output, ok, prompt});
  }
  return results;
}

export const freshBackend = def => {
  const unplugged = new Set();   // cable numbers pulled by a check
  let spec = startSpec(def);
  // a lab whose faults are in the cables (`fixedLinks`) holds its own spec, so the fix can change them: no console command moves a cable
  const host = def.fixedLinks ? {spec: () => spec, setSpec: next => { spec = next; return []; }, cut: () => unplugged} : null;
  const backend = host ? engineBackend(host) : engineBackend(spec, {cut: () => unplugged});
  if (host) backend.recable = () => { spec = {...spec, links: structuredClone(def.fixedLinks)};
    if (def.replacement) spec.nodes = spec.nodes.map(n => n.kind === "hub" ? {...def.replacement} : n); };
  return Object.assign(backend, {unplugged});
};
