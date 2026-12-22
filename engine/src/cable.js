// Cable types: what a link's cable and its two ports allow (docs/spec-format.md, "Cable types").
//
// TEACHING MODEL. Linux has no equivalent of any of this: a veth pair is always "plugged in the right way", has no
// media, and carries no HDLC. So nothing here is validated against Linux. It is covered by unit tests
// (engine/test/cables.test.js), and the engine's Ethernet behaviour is untouched: a link without a `cable` key,
// and no `media` on its ports, is the "auto" cable and behaves exactly as it always did.
//
//   copper rule   Devices fall in two groups: end devices (host, server, router) and network devices (switch).
//                 Different groups need a straight-through cable, the same group a crossover cable. Either end may
//                 have `autoMdix: true`, which makes any copper cable work. A wrong copper cable is not an error:
//                 the link is down from the start, with a reason.
//   media         Ports are copper unless the node's `media` says "fiber" or "serial". Fiber cables need fiber ports
//                 at both ends, copper cables copper ports, serial cables serial ports (routers only). A mismatch
//                 cannot be plugged in, so it is a spec error.
//   serial        One end is the DCE (the link's `dce`) and must have a `clockRate`; both ends must use the same
//                 `encapsulation` (hdlc by default, or ppp). Otherwise the line protocol is down, with a reason.

import {nodeModelPorts, autoMdixOf} from "./models.js";

export const CABLES = ["auto", "straight", "crossover", "fiber", "serial"];
export const MEDIA = ["copper", "fiber", "serial"];
export const ENCAPSULATIONS = ["hdlc", "ppp"];
/** Default speed of a fiber link (bits/s), as a shaper: 1 Gbit/s, one millisecond of tokens, a megabyte of queue. */
export const FIBER_SHAPE = {rate: 1e9, burst: 125000, limit: 1000000};
/** Queue (bytes) in front of a serial line; the line rate is the clock rate. */
export const SERIAL_QUEUE = 50000;
export const CLOCK_RATE_RANGE = [1200, 100000000];

const GROUP = {host: "end", server: "end", router: "end", switch: "network", hub: "network"};
const LABEL = {straight: "straight-through", crossover: "crossover"};
const isObj = x => x !== null && typeof x === "object" && !Array.isArray(x);

/** The port's media: what the node's `media` says, else what its hardware model says (models.js), else "copper". */
export const mediaOf = (node, port) => (isObj(node?.media) && MEDIA.includes(node.media[port]) ? node.media[port] : nodeModelPorts(node).find(p => p.name === port)?.media ?? "copper");

/** Which copper cable two kinds of device need. */
export const copperNeeds = (kindA, kindB) => GROUP[kindA] === GROUP[kindB] ? "crossover" : "straight";

/**
 * Check one cable. `a` and `b` are the ends: {ref: "R1:eth0", node: <spec node>}; `opts` is the link's options object.
 * Returns {cable, media, errors: [message], warnings: [message], reason, serial}:
 *   cable    what the spec says ("auto" when it says nothing)
 *   media    "copper" | "fiber" | "serial", or null when the ends do not fit (an error)
 *   reason   why the link is down from the start, or null
 *   serial   for a serial cable: {dce, dte, clockRate, encapsulation: {a, b}}, else null
 */
export function analyzeCable(a, b, opts = {}) {
  const cable = opts.cable ?? "auto";
  const out = {cable, media: null, errors: [], warnings: [], reason: null, serial: null};
  const pa = a.ref.split(":")[1], pb = b.ref.split(":")[1];
  const ma = mediaOf(a.node, pa), mb = mediaOf(b.node, pb);
  if (!CABLES.includes(cable)) { out.errors.push(`cable "${cable}" is not one of ${CABLES.join(", ")}`); return out; }
  if (ma === "wireless" || mb === "wireless") { out.errors.push("A wireless interface cannot take a cable"); return out; }
  const wants = {straight: "copper", crossover: "copper", fiber: "fiber", serial: "serial"}[cable];
  if (wants) {
    for (const [e, m] of [[a, ma], [b, mb]]) if (m !== wants)
      out.errors.push(`a ${cable} cable needs a ${wants} port, but ${e.ref} is ${m}` + (wants === "copper" ? "" : ` (set "media": {"${e.ref.split(":")[1]}": "${wants}"} on ${e.ref.split(":")[0]})`));
    if (out.errors.length) return out;
    out.media = wants;
  } else {
    if (ma !== mb) { out.errors.push(`no cable fits ${a.ref} (${ma}) to ${b.ref} (${mb}): the ports use different media`); return out; }
    out.media = ma;
  }
  if (opts.dce !== undefined && out.media !== "serial") out.errors.push(`dce only applies to a serial cable`);

  if (out.media === "copper" && (cable === "straight" || cable === "crossover")) {
    const needs = copperNeeds(a.node?.kind, b.node?.kind);
    if (cable !== needs && !autoMdixOf(a.node) && !autoMdixOf(b.node))
      out.reason = `wrong cable: ${a.ref}–${b.ref} needs ${LABEL[needs]} (${a.node?.kind} to ${b.node?.kind}); ${LABEL[cable]} used`;
  }

  if (out.media === "serial") {
    let dce = null, dte = null;
    if (opts.dce === undefined) out.warnings.push(`serial cable ${a.ref}–${b.ref} has no "dce": nothing gives the line a clock, so the line protocol stays down`);
    else if (opts.dce !== a.ref && opts.dce !== b.ref) out.errors.push(`dce "${opts.dce}" is not one end of this cable (${a.ref} or ${b.ref})`);
    else { dce = opts.dce === a.ref ? a : b; dte = dce === a ? b : a; }
    const enc = e => (isObj(e.node?.encapsulation) && e.node.encapsulation[e.ref.split(":")[1]]) || "hdlc";
    const clockRate = dce && isObj(dce.node?.clockRate) ? dce.node.clockRate[dce.ref.split(":")[1]] ?? null : null;
    out.serial = {dce: dce ? dce.ref : null, dte: dte ? dte.ref : null, clockRate, encapsulation: {a: enc(a), b: enc(b)}};
    if (!dce) out.reason = `line protocol down: no DCE end chosen for ${a.ref}–${b.ref} (set "dce" on the cable)`;
    else if (clockRate === null) out.reason = `line protocol down: no clock rate on the DCE end ${dce.ref}`;
    else if (enc(a) !== enc(b)) out.reason = `line protocol down: encapsulation mismatch (${a.ref} ${enc(a)}, ${b.ref} ${enc(b)})`;
  }
  return out;
}
