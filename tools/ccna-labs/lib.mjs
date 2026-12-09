// Shared by tools/gen-ccna-labs.mjs and cli/test/ccna-labs.test.js: load the lab definitions, build the unconfigured
// network, apply the answer through each device's own console, and run the checks the guide lists.
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {createSession} from "../../cli/src/index.js";
import {engineBackend} from "../../cli/src/backends/engine.js";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const COURSES = {
  ITN: "Introduction to Networks",
  SRWE: "Switching, Routing and Wireless Essentials",
  ENSA: "Enterprise Networking, Security and Automation",
  NET: "Network Security",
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

/** The starting network: devices placed and cabled, nothing configured. */
export function startSpec(def) {
  return {version: 1, name: def.title, about: def.about, nodes: structuredClone(def.nodes), links: structuredClone(def.links)};
}

/** answer: {DEVICE: "lines typed in configuration mode"}. Blank lines and lines starting with "!" are ignored. */
export const answerLines = text => text.split("\n").map(l => l.trim()).filter(l => l && !l.startsWith("!"));

export function answerFile(def) {
  const out = [`! ${def.title}: the finished configuration of each device.`,
    `! Type these lines in configuration mode (enable, then configure terminal), or paste them into the device console.`];
  for (const [device, text] of Object.entries(def.answer)) out.push("", `! ===== ${device} =====`, ...answerLines(text));
  return out.join("\n") + "\n";
}

/** Type the answer into every device's console. Returns the list of refused lines (should be empty). */
export function applyAnswer(def, backend) {
  const refused = [], sessions = {};
  for (const [device, text] of Object.entries(def.answer)) {
    const s = sessions[device] = createSession(backend, device);
    s.exec("enable"); s.exec("configure terminal");
    for (const line of answerLines(text)) {
      const out = s.exec(line).output;
      if (/^%|\n%/.test(out)) refused.push(`${device}: ${line} -> ${out}`);
    }
    s.exec("end");
  }
  return {refused, sessions};
}

/** Run every check in order. Returns [{check, output, ok}]. A check with `wait` lets that many seconds pass first. */
export function runChecks(def, backend, sessions = {}) {
  const results = [];
  const session = d => { if (!sessions[d]) { sessions[d] = createSession(backend, d); sessions[d].exec("enable"); } return sessions[d]; };
  for (const c of def.checks) {
    const s = session(c.device);
    if (c.wait) s.exec(`wait ${c.wait}`);
    const output = s.exec(c.command).output;
    const patterns = [].concat(c.expect);
    const ok = patterns.every(p => p instanceof RegExp ? p.test(output) : output.includes(p)) && !(c.reject && [].concat(c.reject).some(p => p instanceof RegExp ? p.test(output) : output.includes(p)));
    results.push({check: c, output, ok});
  }
  return results;
}

export const freshBackend = def => engineBackend(startSpec(def));
