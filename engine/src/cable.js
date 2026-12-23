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
//   categories    A copper cable may name its `category`, `shielded` and `plenum`; a fiber one its `fiber` type, `connector` and
//                 the `transceivers` in the two ports; any cable its `length` in metres. All are optional and a cable without them
//                 behaves as before. A wrong connector or module, SX against LX or on single-mode fiber, or a run over its limit leaves
//                 the link down with a reason. Shielding and plenum jackets are recorded and shown; they change nothing here.
//                 A real over-length run may link and lose frames: here it simply does not come up, so every run is the same.
//   serial        One end is the DCE (the link's `dce`) and must have a `clockRate`; both ends must use the same
//                 `encapsulation` (hdlc by default, or ppp). Otherwise the line protocol is down, with a reason.

import {nodeModelPorts, autoMdixOf} from "./models.js";
import {lineProblem} from "./wan-line.js";

export const CABLES = ["auto", "straight", "crossover", "rollover", "fiber", "dac", "coax", "serial", "catv", "phone", "cellular"];
// catv: coaxial cable with F connectors, as cable television and cable internet use (the "coax" above is the old thin Ethernet with BNC).
// phone: a telephone line with RJ-11. pon: the single-mode fiber of a provider's shared access network, with SC/APC (ITU-T G.984.2 allows SC).
// cellular: the radio link between a cellular modem and a tower, drawn as a cable (a teaching model).
export const MEDIA = ["copper", "fiber", "serial", "coax", "catv", "phone", "pon", "cellular"];
const MEDIA_NAMES = {copper: "copper Ethernet (RJ-45)", fiber: "fiber", serial: "serial", coax: "thin coax (BNC)", catv: "coaxial (F connector)",
  phone: "telephone line (RJ-11)", pon: "access fiber (SC)", cellular: "cellular radio"};
const CABLE_NAMES = {catv: "a coaxial cable with F connectors", phone: "a telephone cable", cellular: "a cellular radio link"};
export const CATEGORIES = ["cat5e", "cat6", "cat6a", "cat8"];
export const FIBER_TYPES = ["om3", "om4", "os2"];
export const CONNECTORS = ["lc", "sc", "st", "mpo"];
/**
 * sx: 1000BASE-SX, 850 nm, multimode only. lx: 1000BASE-LX, 1310 nm, single-mode or multimode (IEEE 802.3 clause 38). On the
 * older OM1 and OM2 fiber LX also needs a mode-conditioning patch cord (Cisco SFP module data sheet); neither is offered here.
 */
export const TRANSCEIVERS = ["sx", "lx"];
export const MAX_LENGTH = 100000;
/** The link options that describe the cable run itself. */
export const DETAIL_KEYS = ["category", "shielded", "plenum", "length", "fiber", "connector", "transceivers"];

// Reach in metres by speed (bits/s), fastest first. Standards, with what is simplified:
//   twisted pair  100 m channel (ANSI/TIA-568; IEEE 802.3 clauses 40 and 55).
//   Cat 5e        1000BASE-T. IEEE 802.3bz also runs 2.5 Gb/s on it; that is not modelled, nor 5 Gb/s on Cat 6.
//   Cat 6         10GBASE-T to 55 m, the best case. TIA TSB-155 guarantees 37 m; from 37 to 55 m it depends on crosstalk from
//                 neighbouring cables. Only the 55 m case is modelled.
//   Cat 8         25 and 40GBASE-T to 30 m (IEEE 802.3bq, TIA-568); longer, it carries 10GBASE-T to 100 m as Cat 6A does.
//   multimode     1000BASE-SX and -LX: 550 m on OM3 and OM4 (IEEE 802.3 clause 38; some makers rate SX modules further).
//                 10GBASE-SR: 300 m on OM3, 400 m on OM4 (IEEE 802.3 clause 52).
//   single-mode   1000BASE-LX: 5 km (clause 38; some makers' LX modules reach 10 km). 10GBASE-LR: 10 km (clause 52).
//   twinax        passive SFP+ direct attach: up to 7 m (SFF-8431).
//   coax          10BASE2 thin coax with BNC: 185 m at 10 Mb/s (IEEE 802.3 clause 10). F-type coax is not offered.
// Connectors: SFP modules take LC; SC and ST are older; MPO carries the parallel fibers of 40 and 100 Gb/s. A plenum jacket is a
// fire rating (CMP, US National Electrical Code) and changes nothing here.
const REACH = {
  cat5e: [[1e9, 100]], cat6: [[1e10, 55], [1e9, 100]], cat6a: [[1e10, 100]], cat8: [[4e10, 30], [1e10, 100]],
  om3: [[1e10, 300], [1e9, 550]], om4: [[1e10, 400], [1e9, 550]], os2: [[1e10, 10000]],
  dac: [[1e10, 7]], coax: [[1e7, 185]],
};
export const ENCAPSULATIONS = ["hdlc", "ppp"];
/** Default speed of a fiber link (bits/s), as a shaper: 1 Gbit/s, one millisecond of tokens, a megabyte of queue. */
export const FIBER_SHAPE = {rate: 1e9, burst: 125000, limit: 1000000};
/** Queue (bytes) in front of a serial line; the line rate is the clock rate. */
export const SERIAL_QUEUE = 50000;
export const CLOCK_RATE_RANGE = [1200, 100000000];

const GROUP = {host: "end", server: "end", router: "end", switch: "network", hub: "network", modem: "network", cloud: "network"};
const LABEL = {straight: "straight-through", crossover: "crossover"};
const isObj = x => x !== null && typeof x === "object" && !Array.isArray(x);

/** The port's media: what the node's `media` says, else what its hardware model says (models.js), else "copper". */
export const mediaOf = (node, port) => (isObj(node?.media) && MEDIA.includes(node.media[port]) ? node.media[port] : nodeModelPorts(node).find(p => p.name === port)?.media ?? "copper");

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const NAMES = {cat5e: "Cat 5e", cat6: "Cat 6", cat6a: "Cat 6a", cat8: "Cat 8", om3: "multimode OM3", om4: "multimode OM4", os2: "single-mode OS2"};
const MODE = {om3: "multimode", om4: "multimode", os2: "single-mode"};
const metresText = m => m >= 1000 ? `${m / 1000} km` : `${m} m`;
export const speedText = bits => bits >= 1e9 ? `${bits / 1e9} Gb/s` : bits >= 1e6 ? `${bits / 1e6} Mb/s` : `${bits / 1000} kb/s`;

/** Is anything about the run itself written on this cable? */
export const hasDetail = (opts = {}) => ["rollover", "dac", "coax"].includes(opts.cable) || DETAIL_KEYS.some(k => opts[k] !== undefined);

/** Why the cable settings in `opts` are not usable (messages), given the media the cable plugs into. */
function detailErrors(opts, cable, media) {
  const errors = [], list = a => a.map(x => `"${x}"`).join(", ");
  const only = (key, ok, where) => { if (opts[key] !== undefined && !ok) errors.push(`${key} only applies to ${where}`); };
  const fibre = media === "fiber" || media === "pon";
  only("category", media === "copper", "a twisted pair cable");
  only("shielded", media === "copper", "a twisted pair cable");
  only("plenum", media !== "serial" && media !== "cellular", "a network cable");
  for (const key of ["fiber", "connector", "transceivers"]) only(key, fibre && cable !== "dac", "a fiber cable");
  if (errors.length) return errors;
  for (const [key, values] of [["category", CATEGORIES], ["fiber", FIBER_TYPES], ["connector", CONNECTORS]])
    if (opts[key] !== undefined && !values.includes(opts[key])) errors.push(`${key} must be one of ${list(values)}`);
  for (const key of ["shielded", "plenum"]) if (opts[key] !== undefined && typeof opts[key] !== "boolean") errors.push(`${key} must be true or false`);
  const n = opts.length;
  if (n !== undefined && !(typeof n === "number" && n > 0 && n <= MAX_LENGTH)) errors.push(`length must be a number of metres, more than 0 and at most ${MAX_LENGTH}`);
  const t = opts.transceivers;
  if (t !== undefined && !(Array.isArray(t) && t.length === 2 && t.every(x => x === null || TRANSCEIVERS.includes(x))))
    errors.push(`transceivers lists one for each end of the cable: ${list(TRANSCEIVERS)} or null`);
  return errors;
}

/** The reaches that apply to this cable, or null when no type is known. */
function reachOf(cable, media, opts) {
  if (cable === "dac" || media === "coax") return REACH[cable === "dac" ? "dac" : "coax"];
  if (media === "copper") return opts.category ? REACH[opts.category] : null;
  if (media === "fiber") return opts.fiber ? REACH[opts.fiber] : null;
  return null;
}

/** Why this run cannot carry a link (null when it can). */
function detailReason(a, b, cable, media, opts) {
  const pair = `${a.ref}–${b.ref}`, refs = [a.ref, b.ref], t = opts.transceivers || [null, null];
  if (cable === "rollover") return `${pair}: a rollover cable is for a console port (PC to router or switch); it cannot carry a network link`;
  if (media === "pon") {
    if (opts.connector && opts.connector !== "sc") return `${pair}: an ${opts.connector.toUpperCase()} connector does not fit these ports: access fiber ends in SC`;
    if (opts.fiber && opts.fiber !== "os2") return `${pair}: access fiber is single-mode; ${NAMES[opts.fiber]} fiber does not work here`;
    return null;
  }
  if (opts.connector && opts.connector !== "lc")
    return `${pair}: an ${opts.connector.toUpperCase()} connector does not fit these ports, which take LC` + (opts.connector === "mpo" ? " (MPO is for 40 and 100 Gb/s fiber)" : "");
  if (media === "fiber" && cable !== "dac") {
    if (t[0] && t[1] && t[0] !== t[1])
      return `${pair}: ${refs[0]} has an ${t[0].toUpperCase()} transceiver and ${refs[1]} an ${t[1].toUpperCase()} one; SX (multimode) and LX (single-mode or multimode) use different wavelengths, so both ends must match`;
    const sx = t.indexOf("sx");
    if (opts.fiber === "os2" && sx >= 0) return `${pair}: single-mode fiber is plugged into the SX transceiver in ${refs[sx]}, which works only on multimode fiber`;
  }
  if (opts.length === undefined) return null;
  const mode = t[0] || t[1];
  // a run of no stated type is held to the loosest limit its media has: 100 m of twisted pair; fiber as its transceivers, else single-mode
  const reach = reachOf(cable, media, opts) ?? (media === "copper" ? REACH.cat5e : media === "fiber" ? REACH[mode === "sx" ? "om3" : "os2"] : null);
  if (!reach) return null;
  // the ports here run at 1 Gb/s at most; 1000BASE-LX stops at 5 km although 10GBASE-LR goes further
  const limit = reach === REACH.os2 ? 5000 : reach[reach.length - 1][1];
  if (opts.length <= limit) return null;
  const kind = opts.fiber ? MODE[opts.fiber] : mode === "sx" ? "multimode" : "";
  const what = cable === "dac" ? "twinax" : media === "coax" ? "coax" : media === "fiber" ? `${kind ? kind + " " : ""}fiber` : `${NAMES[opts.category] || "twisted pair"}`;
  return `${pair}: ${opts.length} m of ${what} is over the ${metresText(limit)} limit`;
}

/**
 * The cable in words: {type, connector, length, best}. `best` is the fastest speed (bits/s) this kind of run can carry at this
 * length, or null when its category or fiber type is not stated (or nothing can run).
 */
function factsOf(cable, media, needs, opts) {
  const words = [];
  if (cable === "dac") words.push("Twinax direct attach (DAC)");
  else if (media === "coax") words.push("Coax");
  else if (media === "serial") words.push("Serial");
  else if (media === "catv") words.push("Coaxial cable");
  else if (media === "phone") words.push("Telephone line");
  else if (media === "cellular") words.push("Cellular radio link");
  else if (media === "pon") words.push("Single-mode access fiber");
  else if (media === "fiber") words.push(opts.fiber ? `${MODE[opts.fiber][0].toUpperCase() + MODE[opts.fiber].slice(1)} fiber (${opts.fiber.toUpperCase()})` : "Fiber");
  else {
    words.push(`${opts.category ? NAMES[opts.category] + " t" : "T"}wisted pair`);
    words.push(cable === "rollover" ? "rollover" : (cable === "auto" ? needs : cable) === "crossover" ? "crossover" : "straight-through");
  }
  if (opts.shielded) words.push("shielded");
  if (opts.plenum) words.push("plenum");
  const connector = cable === "dac" ? "SFP" : media === "copper" ? "RJ-45" : media === "coax" ? "BNC" : media === "serial" ? "Serial"
    : media === "catv" ? "F" : media === "phone" ? "RJ-11" : media === "cellular" ? "Antenna" : media === "pon" ? (opts.connector || "sc").toUpperCase() : (opts.connector || "lc").toUpperCase();
  const reach = cable === "rollover" ? null : reachOf(cable, media, opts);
  const best = reach?.find(([, m]) => opts.length === undefined || opts.length <= m)?.[0] ?? null;
  return {type: words.join(", "), connector, length: opts.length ?? null, best};
}

/**
 * PPP authentication on a serial line (RFC 1334 PAP, RFC 1994 CHAP): why `asker` does not accept `other`, or null. The accounts are
 * each router's `username` entries, used as IOS uses them: for CHAP both ends need the same password, filed under the other end's
 * name; `ppp chap hostname` and `ppp chap password` stand in when a router signs in under another name or has no entry. Worked out
 * from the two configurations, without the frames of the exchange (they are simulated for PPPoE only, pppoe.js).
 */
function pppProblem(asker, other) {
  const settings = e => (isObj(e.node?.ppp) && e.node.ppp[e.ref.split(":")[1]]) || {};
  const name = e => e.node?.hostname ?? e.node?.name;
  const account = (e, user) => { const users = e.node?.management?.users; return users && Object.hasOwn(users, user) ? users[user] : undefined; };
  const mine = settings(asker), theirs = settings(other), method = mine.authentication;
  if (!method) return null;
  const who = e => e.ref.split(":")[0];
  const refused = why => `line protocol down: ${who(asker)} did not accept ${who(other)} (${method.toUpperCase()}): ${why}`;
  const check = (user, sent) => {
    const entry = account(asker, user);
    if (!entry) return refused(`${who(asker)} has no "username ${user}" entry`);
    if (entry.password === undefined) return refused(`"username ${user}" on ${who(asker)} has a secret; this needs a password`);
    return entry.password === sent ? null : refused(`the password for "${user}" does not match`);
  };
  if (method === "pap") return theirs.pap ? check(theirs.pap.username, theirs.pap.password) : refused(`${who(other)} sends no PAP name and password`);
  if ((theirs.chap?.hostname ?? name(other)) === name(asker)) return refused(`both ends are called "${name(asker)}": give each router its own hostname`);
  const secret = account(other, name(asker))?.password ?? theirs.chap?.password;
  if (secret === undefined) return refused(`${who(other)} has no password to answer with`);
  return check(theirs.chap?.hostname ?? name(other), secret);
}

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
  const out = {cable, media: null, errors: [], warnings: [], reason: null, serial: null, noPower: false};
  const pa = a.ref.split(":")[1], pb = b.ref.split(":")[1];
  const ma = mediaOf(a.node, pa), mb = mediaOf(b.node, pb);
  if (!CABLES.includes(cable)) { out.errors.push(`cable "${cable}" is not one of ${CABLES.join(", ")}`); return out; }
  if (ma === "wireless" || mb === "wireless") { out.errors.push("A wireless interface cannot take a cable"); return out; }
  const wants = {straight: "copper", crossover: "copper", rollover: "copper", fiber: "fiber", dac: "fiber", coax: "coax", serial: "serial", catv: "catv", phone: "phone", cellular: "cellular"}[cable];
  if (wants) {
    const fits = m => m === wants || (cable === "fiber" && m === "pon");   // access fiber takes the same single-mode fiber
    const what = cable === "dac" ? "a twinax (DAC) cable needs an SFP port" : CABLE_NAMES[cable] ? `${CABLE_NAMES[cable]} needs a ${MEDIA_NAMES[wants]} port` : `a ${cable} cable needs a ${wants} port`;
    for (const [e, m] of [[a, ma], [b, mb]]) if (!fits(m))
      out.errors.push(`${what}, but ${e.ref} is ${["catv", "phone", "pon", "cellular"].includes(m) || CABLE_NAMES[cable] ? MEDIA_NAMES[m] : m}` +
        (["copper", "fiber", "coax", "serial"].includes(wants) && ["copper", "fiber", "coax", "serial"].includes(m) && wants !== "copper" && cable !== "dac" ? ` (set "media": {"${e.ref.split(":")[1]}": "${wants}"} on ${e.ref.split(":")[0]})` : ""));
    if (out.errors.length) return out;
    out.media = ma;
  } else {
    if (ma !== mb) {
      const names = ["catv", "phone", "pon", "cellular"];
      out.errors.push(`no cable fits ${a.ref} (${names.includes(ma) || names.includes(mb) ? MEDIA_NAMES[ma] : ma}) to ${b.ref} (${names.includes(ma) || names.includes(mb) ? MEDIA_NAMES[mb] : mb}): the ports use different ${names.includes(ma) || names.includes(mb) ? "connectors" : "media"}`);
      return out;
    }
    out.media = ma;
  }
  if (opts.dce !== undefined && out.media !== "serial") out.errors.push(`dce only applies to a serial cable`);
  out.errors.push(...detailErrors(opts, cable, out.media));
  if (out.errors.length) return out;

  if (out.media === "copper" && (cable === "straight" || cable === "crossover")) {
    const needs = copperNeeds(a.node?.kind, b.node?.kind);
    if (cable !== needs && !autoMdixOf(a.node) && !autoMdixOf(b.node))
      out.reason = `wrong cable: ${a.ref}–${b.ref} needs ${LABEL[needs]} (${a.node?.kind} to ${b.node?.kind}); ${LABEL[cable]} used`;
  }

  if (out.media !== "serial") out.reason ??= detailReason(a, b, cable, out.media, opts);
  out.reason ??= lineProblem(a, b, opts);
  // Power over Ethernet (IEEE 802.3af, at, bt) needs twisted pair that could carry the link: not fiber or coax, not a rollover, not
  // a run over the channel length
  out.noPower = out.media !== "copper" || cable === "rollover" || opts.length > (REACH[opts.category] ?? REACH.cat5e).at(-1)[1];
  out.facts = factsOf(cable, out.media, copperNeeds(a.node?.kind, b.node?.kind), opts);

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
    else if (enc(a) === "ppp") out.reason = pppProblem(a, b) ?? pppProblem(b, a);
  }
  return out;
}
