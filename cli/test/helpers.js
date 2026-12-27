// Shared test helpers: every spec in the repository, and a blank copy of one device.
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** [{file, spec}] for every network spec under examples/ and validate/. */
export function allSpecs() {
  const out = [];
  const walk = dir => {
    for (const e of fs.readdirSync(dir, {withFileTypes: true})) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if ((e.name.endsWith(".json") || e.name.endsWith(".net"))) {
        let s; try { s = JSON.parse(fs.readFileSync(p, "utf8")); } catch { continue; }
        if (s && Array.isArray(s.nodes) && Array.isArray(s.links)) out.push({file: path.relative(ROOT, p), spec: s});
      }
    }
  };
  walk(path.join(ROOT, "examples")); walk(path.join(ROOT, "validate"));
  return out.sort((a, b) => a.file.localeCompare(b.file));
}

/** Clear one device's configuration on the same topology ID for replay.
 * Pin the hostname to that ID so a blank modeled device does not load its factory startup settings.
 */
export function blankDevice(spec, device) {
  const s = structuredClone(spec);
  const i = s.nodes.findIndex(n => n.name === device);
  const {kind, about, model, modules} = s.nodes[i];
  s.nodes[i] = {name: device, kind, ...(about !== undefined ? {about} : {}), ...(model !== undefined ? {model} : {}), ...(modules !== undefined ? {modules} : {})};
  s.links = s.links.map(([a, b, delay, settings]) => {
    if (!settings) return delay === undefined ? [a, b] : [a, b, delay];
    if (a.startsWith(device + ":")) delete settings.shape;
    if (b.startsWith(device + ":")) delete settings.shapeBack;
    return Object.keys(settings).length ? [a, b, delay, settings] : [a, b, delay];
  });
  return s;
}

/** An OSPF area in the engine's own spelling (engine/src/ospf.js normArea): 256 and "0.0.1.0" are the same area. */
export const dotted = a => typeof a === "number" || /^\d+$/.test(String(a)) ? [24, 16, 8, 0].map(b => (+a >>> b) & 255).join(".") : a;

/** `reload`, answering its questions: no to saving (a test saves with write), yes to proceeding. Returns what the restart printed. */
export function reload(s, {save = false} = {}) {
  s.exec("reload");
  if (s.prompt().startsWith("Save?")) s.exec(save ? "yes" : "no");
  if (!s.prompt().startsWith("Proceed")) throw new Error(`reload did not ask to proceed: ${s.prompt()}`);
  return s.exec("").output;
}

// The CLI prints defaults away: an OSPF area written as 1 or "0.0.0.0", `preempt: true`, split horizon "simple" (the engine's default). A hand-written
// spec may spell them out. Only spellings the engine reads identically are folded together (engine/src/ospf.js normArea, rip.js `splitHorizon ?? "simple"`);
// cli/test/roundtrip-nested.test.js pins the forms that matter one by one.
export function canon(node) {
  const {flash, ...n} = structuredClone(node);  // Flash contents round-trip with the project, alongside the startup snapshot.
  if (n.ospf?.networks) n.ospf.networks = n.ospf.networks.map(e => {
    if (typeof e !== "object") return e;
    const o = {...e}; if (o.area !== undefined) o.area = dotted(o.area); if (o.area === "0.0.0.0") delete o.area;
    return Object.keys(o).length === 1 ? o.network : o;
  });
  if (n.ospf?.ranges) n.ospf.ranges = n.ospf.ranges.map(r => ({...r, area: dotted(r.area)}));   // `area 1` and `area 0.0.0.1` name the same area
  for (const g of n.vrrp || []) if (g.preempt === true) delete g.preempt;
  for (const k of ["rip", "ripng"]) if (n[k]?.splitHorizon === "simple") delete n[k].splitHorizon;
  return n;
}
