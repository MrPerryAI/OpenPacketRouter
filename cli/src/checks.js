// Practice checks: "PC1 can reach the file server", tried on a copy of the network. They tell a student what works and what does not
// yet; there is no score and nothing is hidden (the checks are plain data in the project, under `checks`).
//
//   runPracticeChecks(spec, {cut, layout}) -> [{text, hint, status: "done" | "no" | "wait" | "broken", seen}]
//
// The network is built again from a copy of the spec, so the running one is never touched. A check comes from a project file that
// anyone may have written, so each one is validated before use (no patterns or code, only names, addresses and numbers), the list
// and its texts are bounded, and the copy has an event budget so a broadcast storm ends with a message instead of a frozen page.
// No node: imports: Studio runs this in the browser.
import {homeRouterOfPart} from "./homeRouter.js";
import {management as wire, spec as specMod, models, dhcp as dhcpMod, addr6, cable as cableMod, things, pdu as pduMod} from "./engine-modules.js";
import {ipToInt, intToIp, networkOf, maskToPrefix} from "./types.js";

// A routing `network` line means a subnet (or an interface) and, for OSPF, an area. Older projects and the course write it with a
// prefix length, a wildcard, a mask or (RIP, EIGRP, BGP) a class; all are compared by what they select. null: not such a line.
function networkLine(text, heading) {
  const router = /^router (ospf|bgp|rip|eigrp)\b/.exec(heading)?.[1];
  const m = router && /^network (interface \S+|[\d.]+(?:\/\d{1,2}| mask [\d.]+| [\d.]+)?)(?: area ([\d.]+))?$/.exec(text);
  if (!m) return null;
  const [, what, area] = m;
  const number = area === undefined ? null : area.includes(".") ? ipToInt(area) : +area;
  if (what.startsWith("interface ")) return {net: what, area: number};
  const [, address, length, mask, wildcard] = /^([\d.]+)(?:\/(\d+)| mask ([\d.]+)| ([\d.]+))?$/.exec(what);
  if (!isIp4(address)) return null;
  const first = +address.split(".")[0];
  const bits = length !== undefined ? +length
    : mask !== undefined ? (isIp4(mask) ? maskToPrefix(mask) : null)
    : wildcard !== undefined ? (isIp4(wildcard) ? maskToPrefix(intToIp(~ipToInt(wildcard))) : null)
    : router !== "ospf" && first < 224 ? (first < 128 ? 8 : first < 192 ? 16 : 24) : null;
  return bits === null || bits > 32 ? null : {net: networkOf(address, bits) + "/" + bits, address: networkOf(address, bits), bits, area: number};
}

const {DEVICES} = things;
import {engineBackend, stateOf, convergeTime} from "./backends/engine.js";
import {runningConfig} from "./render.js";
import {iosRuleText, listRule} from "./classic.js";

export const MAX_CHECKS = 50;
const MAX_TEXT = 200, MAX_HINT = 500, MAX_VALUE = 200;
const EVENT_BUDGET = 400000, CHUNK = 4000;
const FLOODED = "The network never settles: a loop or a flood of frames keeps it busy. Look for a loop without spanning tree.";
const SETTLING = "The network is still settling. Check again in a moment.";

// ---------------------------------------------------------------- the kinds of check and their fields

const device = (key = "device", label = "Device") => ({key, label, type: "device"});
const text = (key, label, extra) => ({key, label, type: "text", ...extra});
const number = (key, label, min, max, extra) => ({key, label, type: "number", min, max, ...extra});
const choice = (key, label, options, extra) => ({key, label, type: "choice", options, ...extra});
const cableLabel = value => value.startsWith("cat") ? "Cat " + value.slice(3) : value.toUpperCase();
export const validNumberText = (field, value) => (field.decimal ? /^\d+(?:\.\d+)?$/ : /^\d+$/).test(value);
const reach = {key: "reach", label: "Expected result", type: "reach"};
const port = (key = "port", extra) => ({key, label: "Port or interface", type: "port", ...extra});

// A field that names a device has type "device", or `names` when it may also hold an address or a page. renamedInCheck goes by
// these marks, so a new field needs one (tests/studio/checks.test.mjs fails until it has, or is listed there as naming none).
const toField = {...text("to", "To (address or name)"), names: "device"};

export const CHECK_KINDS = {
  ping: {label: "Ping", fields: [device("from", "From"), toField, reach]},
  call: {label: "Phone call", fields: [device("from", "From phone"), device("to", "To phone"), text("number", "Line number the second phone must have", {optional: true})]},
  connect: {label: "Connection to a port", fields: [device("from", "From"), toField, number("port", "TCP port", 1, 65535), reach, {key: "refusal", label: "A refusal also counts as reached", type: "flag"}]},
  web: {label: "Web page", fields: [device("from", "From"), text("url", "Page, such as shop.example.com", {names: "url"}), choice("result", "Expected result", ["the page loads", "the web filter blocks it", "two visits get different pages"]), text("contains", "Text on the page", {optional: true})]},
  device: {label: "Device state", fields: [device(), text("state", "State, such as on, locked or 21"), {...device("trigger", "First, at this sensor"), optional: true}, text("event", "This happens, such as motion or temperature 30", {optional: true})]},
  topic: {label: "Message on an MQTT broker", fields: [device("device", "Broker"), text("topic", "Topic"), text("value", "Last message"), {...device("trigger", "First, at this sensor"), optional: true}, text("event", "This happens, such as motion or temperature 30", {optional: true})]},
  lookup: {label: "Name lookup", fields: [device("from", "From"), text("name", "Name"), text("address", "Expected address", {optional: true}), text("server", "Ask this DNS server", {optional: true, names: "device"})]},
  address: {label: "IP address", fields: [device(), port("port", {optional: true}), text("address", "Address, such as 10.0.0.1/24", {optional: true}), {key: "dhcp", label: "Must come from DHCP", type: "flag"}]},
  vlan: {label: "VLAN exists", fields: [device(), number("vlan", "VLAN", 1, 4094), text("name", "VLAN name", {optional: true})]},
  access: {label: "Port in a VLAN", fields: [device(), port(), number("vlan", "VLAN", 1, 4094), {key: "set", label: "Must be set with switchport mode access", type: "flag"}]},
  trunk: {label: "Trunk port", fields: [device(), port(), text("vlans", "VLANs it must carry, such as 10,20", {optional: true})]},
  port: {label: "Port state", fields: [device(), port(), choice("state", "State", ["up", "down", "forwarding", "blocking", "in a port-channel", "err-disabled"])]},
  route: {label: "Route", fields: [device(), text("prefix", "Network, such as 10.2.0.0/24"), choice("protocol", "Learned by", ["", "static", "connected", "ospf", "eigrp", "rip", "bgp"], {optional: true}), text("via", "Next hop", {optional: true})]},
  neighbor: {label: "Neighbor", fields: [device(), choice("protocol", "Protocol", ["cdp", "lldp", "ospf", "eigrp", "bgp"]), device("neighbor", "Neighbor")]},
  root: {label: "Spanning tree root", fields: [device(), number("vlan", "VLAN", 1, 4094)]},
  hsrp: {label: "HSRP role", fields: [device(), choice("state", "Role", ["active", "standby"]), number("group", "Group", 0, 4095, {optional: true})]},
  file: {label: "Stored file", fields: [device(), text("name", "File name")]},
  serverLogin: {label: "SSH uses a server with local fallback", fields: [device()]},
  duplex: {label: "Duplex matches on both ends", fields: [device(), port()]},
  switchPort: {label: "Connected to a switch port", fields: [device(), text("socket", "Switch port")]},
  config: {label: "Configuration line", fields: [device(), text("under", "Under this line, such as interface fa0/1", {optional: true}), text("line", "Line that begins with"), {key: "exact", label: "The whole line must match", type: "flag"}, {key: "absent", label: "Must not be there", type: "flag"}, {key: "only", label: "No other line may be under it", type: "flag"}]},
  saved: {label: "Configuration saved", fields: [device()]},
  register: {label: "Router starts with its saved configuration", fields: [device()]},
  cable: {label: "Cable between two devices", fields: [device(), device("peer", "Other device"),
    number("length", "Length of the run in metres, at least", 0.1, 100000, {optional: true, decimal: true}),
    choice("media", "Made of", ["", "twisted pair", "fiber", "twinax", "coax", "coaxial TV", "telephone"], {optional: true}),
    {key: "unshielded", label: "Use unshielded twisted pair (UTP)", type: "flag"},
    choice("module", "Transceiver at both ends", ["", ...cableMod.TRANSCEIVERS], {optional: true, format: value => value.toUpperCase()}),
    choice("category", "Category", ["", ...cableMod.CATEGORIES], {optional: true, format: cableLabel}),
    choice("fiber", "Fiber type", ["", ...cableMod.FIBER_TYPES], {optional: true, format: cableLabel}),
    choice("connector", "Connector", ["", "RJ-45", "LC", "SFP", "BNC", "F", "RJ-11", "SC"], {optional: true}),
    {key: "named", label: "Its category or fiber type must be given", type: "flag"},
    {key: "modules", label: "A fiber transceiver must be given at both ends", type: "flag"}]},
  speed: {label: "Download speed", fields: [device("from", "From"), toField, number("down", "At least this many Mb/s", 1, 10000)]},
  wifi: {label: "Wireless connection", fields: [device("device", "Client or access point"), number("rate", "At least this many Mb/s", 1, 10000, {optional: true}),
    {key: "alone", label: "Its access point shares its channel with no other", type: "flag"}]},
};

/** A device was renamed: every field of `check` that names it takes the new name. Changes the check in place. */
export function renamedInCheck(check, old, name) {
  if (!isObj(check) || !own(CHECK_KINDS, check.type)) return;
  for (const f of CHECK_KINDS[check.type].fields) {
    const value = check[f.key];
    if ((f.type === "device" || f.names === "device") && value === old) check[f.key] = name;
    else if (f.names === "url" && typeof value === "string") check[f.key] = value.replace(/^((?:https?:\/\/)?)([^:/]*)/, (all, scheme, host) => host === old ? scheme + name : all);
  }
}

const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const isObj = x => x !== null && typeof x === "object" && !Array.isArray(x);
const blank = v => v === undefined || v === null || v === "";
const nodeOf = (spec, name) => spec.nodes.find(n => n.name === name);
export const portNames = (spec, name) => {
  const n = nodeOf(spec, name);
  if (!n) return [];
  return [...new Set([...models.nodeModelPorts(n).map(p => p.name), ...Object.keys(isObj(n.ifaces) ? n.ifaces : {}),
    ...spec.links.flatMap(l => l.slice(0, 2)).filter(e => e.startsWith(name + ":")).map(e => e.slice(name.length + 1)),
    ...Object.keys(isObj(n.channels) ? n.channels : {})])];
};
const resolvePort = (spec, name, word) => {
  const tunnel = nodeOf(spec, name)?.kind === "router" && /^tunnel ?(\d{1,10})$/i.exec(String(word).trim());   // so is a tunnel
  if (tunnel) return `Tunnel${+tunnel[1]}`;
  const vlan = nodeOf(spec, name)?.kind === "switch" && /^vlan ?(\d{1,4})$/i.exec(String(word).trim());   // a VLAN interface is there once someone creates it
  return vlan && +vlan[1] >= 1 && +vlan[1] <= 4094 ? `vlan${+vlan[1]}` : models.resolvePortName(portNames(spec, name), word);
};
const hasIp = n => !["switch", "hub", "modem", "cloud"].includes(n.kind) || Object.keys(n.ifaces || {}).length || Object.keys(n.ifaces6 || {}).length;
const vlanList = value => {
  const parts = String(value).split(",").map(x => x.trim());
  return parts.length <= 64 && parts.every(x => /^\d{1,4}$/.test(x) && +x >= 1 && +x <= 4094) ? parts.map(Number) : null;
};
const isPrefix = value => /^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$|^[0-9a-fA-F:]+\/\d{1,3}$/.test(value);

/** Why this check cannot run on this network, in words for a person, or "" when it can. */
export function checkProblem(check, spec) {
  if (!isObj(check)) return "It is not written as a check.";
  if (typeof check.type !== "string" || !own(CHECK_KINDS, check.type)) return "It asks for a kind of test this version does not have.";
  if (typeof check.text !== "string" || !check.text.trim()) return "It has no sentence to show.";
  if (check.text.length > MAX_TEXT) return `Its sentence is longer than ${MAX_TEXT} characters.`;
  if (check.hint !== undefined && (typeof check.hint !== "string" || check.hint.length > MAX_HINT)) return `Its hint must be text of at most ${MAX_HINT} characters.`;
  for (const f of CHECK_KINDS[check.type].fields) {
    const value = check[f.key];
    if (f.type === "reach" || f.type === "flag") { if (value !== undefined && typeof value !== "boolean") return `"${f.label}" must be yes or no.`; continue; }
    if (blank(value)) { if (f.optional) continue; return `"${f.label}" is empty.`; }
    if (typeof value !== "string" && typeof value !== "number") return `"${f.label}" must be text or a number.`;
    if (String(value).length > MAX_VALUE) return `"${f.label}" is too long.`;
    if (f.type === "number" && !(validNumberText(f, value) && +value >= f.min && +value <= f.max)) return `"${f.label}" must be a number from ${f.min} to ${f.max}.`;
    if (f.type === "choice" && !f.options.includes(value)) return `"${f.label}" has a value this version does not know.`;
    if (f.type === "device" && !nodeOf(spec, value)) return `There is no device called ${value} in this network.`;
  }
  if (check.type === "cable") {
    const connectorMedia = {"RJ-45": "twisted pair", LC: "fiber", SFP: "twinax", BNC: "coax", F: "coaxial TV", "RJ-11": "telephone"}[check.connector];
    if (connectorMedia && check.media && check.media !== connectorMedia)
      return `Choose a connector that fits a ${check.media} cable.`;
    const media = check.media || connectorMedia;
    if ((check.category || check.unshielded) && (check.fiber || check.module || check.modules || media && media !== "twisted pair"))
      return "Only twisted pair cables have a category. Choose twisted pair for UTP or a cable category.";
    if ((check.fiber || check.module || check.modules) && media && media !== "fiber")
      return "Choose fiber for a fiber type or a transceiver at each end.";
    if (check.named && media && !["fiber", "twisted pair"].includes(media))
      return "Only twisted pair and fiber cables have a category or fiber type.";
  }
  if (check.type === "config" && check.only && blank(check.under)) return `"No other line may be under it" needs the line it is under.`;
  if (check.type === "config" && check.only && check.absent) return `"No other line may be under it" cannot go with "Must not be there".`;
  const n = check.device === undefined ? null : nodeOf(spec, check.device);
  for (const f of CHECK_KINDS[check.type].fields) if (f.type === "port" && !blank(check[f.key]) && !resolvePort(spec, check.device, check[f.key]))
    return `${check.device} has no port ${check[f.key]}.`;
  if (["ping", "connect", "lookup"].includes(check.type) && !hasIp(nodeOf(spec, check.from))) return `${check.from} has no IP interface to send from.`;
  if (check.type === "device" && !DEVICES[n.model]) return `${check.device} is not one of the small devices.`;
  if (["device", "topic"].includes(check.type) && !blank(check.trigger)) {
    if (!DEVICES[nodeOf(spec, check.trigger).model]) return `${check.trigger} is not one of the small devices.`;
    if (!eventOf(check.event)) return "Write what happens as motion, temperature 30 or input 0 on.";
  }
  if (check.type === "call") for (const name of [check.from, check.to]) if (nodeOf(spec, name).model !== "IP-PHONE") return `${name} is not an IP phone.`;
  if (check.type === "call" && check.from === check.to) return "A phone cannot call itself.";
  if (["vlan", "access", "trunk", "root"].includes(check.type) && n.kind !== "switch") return `${check.device} is not a switch.`;
  if (check.type === "trunk" && !blank(check.vlans) && !vlanList(check.vlans)) return "List the VLANs as numbers, such as 10,20.";
  if (check.type === "route" && !isPrefix(String(check.prefix))) return "Write the network with its prefix length, such as 10.2.0.0/24.";
  if (check.type === "saved" && !["router", "switch"].includes(n.kind)) return `${check.device} has no configuration to save.`;
  if (check.type === "register" && n.kind !== "router") return `${check.device} is not a router, so it has no configuration register.`;
  return "";
}

// ---------------------------------------------------------------- looking at the copy

const isIp4 = s => /^(\d{1,3}\.){3}\d{1,3}$/.test(s) && s.split(".").every(x => +x <= 255);
const isIp = s => isIp4(s) || addr6.isIp6(s);

/** One spelling per address, so that two ways of writing it compare equal. */
const canonIp = s => addr6.isIp6(s) ? addr6.normIp6(s) : isIp4(s) ? s.split(".").map(Number).join(".") : String(s).toLowerCase();
/** An address or prefix as written, keeping the length. */
const canonAddress = s => { const [a, len, ...more] = String(s).split("/"); return more.length || len === undefined ? canonIp(String(s)) : `${canonIp(a)}/${+len}`; };
/** A network: the address with the host bits cleared, and the length. */
const canonPrefix = s => {
  const [a, len] = String(s).split("/"), v6 = addr6.isIp6(a);
  if (!(v6 ? +len <= 128 : isIp4(a) && +len <= 32)) return String(s).toLowerCase();
  if (v6) return `${addr6.intToIp6(addr6.ip6ToInt(a) & addr6.maskOf6(+len))}/${+len}`;
  const n = a.split(".").reduce((all, x) => all * 256 + +x, 0), step = 2 ** (32 - +len), net = n - n % step;
  return `${[24, 16, 8, 0].map(shift => Math.floor(net / 2 ** shift) % 256).join(".")}/${+len}`;
};

/** A test that would tell nothing: shown as "Cannot run". */
class CannotRun extends Error {}

function context(spec, net, cut) {
  const backend = engineBackend({spec: () => spec, network: () => net, setSpec: () => [], cut: () => cut});
  const states = new Map();
  const state = name => { if (!states.has(name)) states.set(name, stateOf(net, name, spec)); return states.get(name); };
  /** Every address a device has now, without prefix length: IPv4 first. */
  const addresses = name => {
    const s = state(name);
    return [...(s.interfaces || []).map(i => i.address), ...(s.addresses6 || []).flatMap(a => a.addresses.map(x => x.address))]
      .filter(Boolean).map(a => a.split("/")[0]);
  };
  return {spec, net, backend, state, addresses, forget: () => states.clear()};
}

const act = (net, action) => {
  const result = specMod.ACTIONS[action.do].run(net, action);
  if (result.storm) throw new Error("event limit reached");   // no answer because of a loop: nothing was tested
  net.settle(1);
  return result;
};

/**
 * The address a ping or connection goes to: a device's own name means its address now. {to} or {seen} when there is none.
 * A test that must fail has to know what it is failing against, so a name is looked up first.
 */
function target(c, k) {
  const to = String(k.to), positive = k.reach !== false;
  if (nodeOf(c.spec, to)) {
    const [first] = c.addresses(to);
    return first ? {to: first, shown: first, device: to} : {seen: `${to} has no IP address.`};
  }
  if (isIp(to)) return {to: canonIp(to), shown: to};
  if (positive) return {to, shown: to};
  const why = noAddress(c, k.from);
  if (why) return {seen: why};
  // Digits and dots are a mistyped address, not a name.
  if (/^[\d.]+$/.test(to)) throw new CannotRun(`${to} is not an address, and ${k.from} could not look up ${to} as a name.`);
  let r;
  try { r = act(c.net, {do: "nslookup", src: k.from, name: to}); }
  catch (e) { if (/event limit/.test(e.message)) throw e; r = {ok: false, error: "it is not a name"}; }
  if (!r.ok || !r.address) throw new CannotRun(`There is no device called ${to}, and ${k.from} could not look up ${to} as a name: ${r.error}.`);
  return {to: r.address, shown: r.address};
}

/** Why nothing can be sent from here yet. */
const noAddress = (c, from) => c.addresses(from).length ? "" : `${from} has no IP address yet.`;

/** A "must fail" test would pass for the wrong reason while there is nobody there to reach. */
const nobody = (c, dst) => {
  if (isIp(dst) && !c.spec.nodes.some(n => c.addresses(n.name).map(canonIp).includes(canonIp(dst)))) return `No device has ${dst} yet.`;
  return "";
};

/** Up to three pings: the first may be lost while addresses are being resolved. */
const pings = (net, src, dst) => {
  let r;
  for (let i = 0; i < 3; i++) {
    r = act(net, {do: "ping", src, dst});
    if (r.ok) break;
  }
  return r;
};
const because = r => r.ok || r.error === "timeout" ? "" : ` (${pduMod.errorWords(r.error)}${r.from ? `, reported by ${r.from}` : ""})`;

/**
 * Something that must fail failed. It counts when the same test works on a copy with the rules taken away
 * (access lists, firewall, port rules, VLAN separation): otherwise the path is broken anyway and nothing was blocked.
 */
function blockedBy(c, k, t, works, result) {
  if (c.open.some(o => {
    o.forget();
    const dst = t.device ? o.addresses(t.device)[0] : t.to;
    return dst && o.addresses(k.from).length && works(o, dst);
  })) return "";
  return `${t.shown} could not be reached from ${k.from} even with no access lists, firewall, port rules or VLANs in the way${because(result)}. Check addresses, gateways, routes and that the ports are up.`;
}

function sameVlans(c, device, port) {
  const sw = c.net.node(device), channel = sw.memberOf.get(port)?.name;
  return {sw, name: channel || port};
}

const protocolName = {cdp: "CDP", lldp: "LLDP", ospf: "OSPF", eigrp: "EIGRP", bgp: "BGP"};

/** "motion", "temperature 30" or "input 0 on" -> what the device action takes, or null. */
function eventOf(text) {
  const words = String(text ?? "").trim().toLowerCase().split(/\s+/);
  if (words.length === 1 && words[0] === "motion") return {motion: true};
  if (words.length === 2 && words[0] === "temperature" && /^-?\d{1,3}(\.\d)?$/.test(words[1])) return {temperature: +words[1]};
  if (words.length === 3 && words[0] === "input" && /^[0-3]$/.test(words[1]) && ["on", "off"].includes(words[2])) return {input: +words[1], value: words[2] === "on"};
  return null;
}
/** Make the check's event happen at its sensor and let the messages travel; "" or why it could not. */
function happen(c, k) {
  if (blank(k.trigger)) return "";
  const r = act(c.net, {do: "device", src: k.trigger, ...eventOf(k.event)});
  if (!r.ok) return r.error;
  c.net.settle(2);
  return "";
}

/** One test on the copy: "" when it passes, else what was seen. */
const TESTS = {
  ping(c, k) {
    const positive = k.reach !== false;
    const t = target(c, k);
    if (t.seen) return t.seen;
    const why = noAddress(c, k.from) || (!positive && nobody(c, t.to));
    if (why) return why;
    const r = pings(c.net, k.from, t.to);
    if (positive && !r.ok && /name server|unknown host/.test(r.error)) return `${k.from} could not look up ${t.to}.`;
    if (positive) return r.ok ? "" : `No reply from ${t.to}${because(r)}.`;
    return r.ok ? `${t.shown} replied.` : blockedBy(c, k, t, (o, dst) => pings(o.net, k.from, dst).ok, r);
  },
  speed(c, k) {
    const t = target(c, k);
    if (t.seen) return t.seen;
    const why = noAddress(c, k.from);
    if (why) return why;
    pings(c.net, k.from, t.to);   // addresses are resolved before the clock starts
    const r = act(c.net, {do: "speedtest", src: k.from, dst: t.to});
    if (!r.ok) return `The speed test from ${k.from} to ${t.shown} failed: ${pduMod.errorWords(r.error)}.`;
    return r.down.mbps >= +k.down ? "" : `${k.from} downloads from ${t.shown} at ${r.down.mbps} Mb/s; it needs at least ${+k.down} Mb/s.`;
  },
  wifi(c, k) {
    const radio = c.net.wireless, ap = radio.aps().find(a => a.node === k.device);
    const station = ap ? null : radio.stations().find(s => s.node === k.device);
    if (!ap && station?.state !== "associated") return `${k.device} is not connected to a wireless network.`;
    if (!blank(k.rate) && !ap && !(station.rate >= +k.rate)) return station.rate === undefined ? `${k.device}'s network names no 802.11 standard, so it has no speed to compare.`
      : `${k.device} is connected at ${station.rate} Mb/s; it needs at least ${+k.rate} Mb/s.`;
    const its = ap ?? radio.aps().find(a => a.node === station.ap);
    return k.alone && its?.sharesAirWith?.length ? `${its.node} shares its channel with ${its.sharesAirWith.join(", ")}.` : "";
  },
  call(c, k) {
    const status = name => c.net.node(name).phoneStatus(), names = [k.from, k.to];
    for (let i = 0; i < 8 && !names.every(n => status(n).registered); i++) c.net.settle(5);
    for (const n of names) if (!status(n).registered) return `${n} is not registered with a call manager. ${status(n).registration}`;
    const number = status(k.to).number;
    if (!number) return `${k.to} has no line number.`;
    if (!blank(k.number) && number !== String(k.number)) return `${k.to} is line ${number}, not ${k.number}.`;
    const press = (src, op) => act(c.net, {do: "phone", src, op, ...(op === "call" ? {number} : {})});
    const dialled = press(k.from, "call");
    if (!dialled.ok) return `${k.from} could not call ${number}: ${dialled.error}.`;
    c.net.settle(1);
    if (status(k.to).call?.state !== "ringing") return `${k.to} did not ring when ${k.from} dialled ${number}.${status(k.from).lastCall ? ` ${k.from} heard: ${status(k.from).lastCall.reason}.` : ""}`;
    press(k.to, "answer");
    c.net.settle(3);
    const connected = names.every(n => status(n).call?.state === "connected");
    if (status(k.from).call) press(k.from, "hangup");
    c.net.settle(2);
    if (!connected) return `The call from ${k.from} to ${k.to} did not connect.`;
    const deaf = names.find(n => !status(n).lastCall?.received);
    return deaf ? `The call connected, but ${deaf} heard nothing.` : "";
  },
  device(c, k) {
    const why = happen(c, k);
    if (why) return why;
    const thing = c.net.node(k.device).thing;
    if (!thing) return `${k.device} is not running.`;
    const seen = thing.value();
    if (seen === null) return `${k.device} has no single state to test.`;
    return seen === String(k.state).trim().toLowerCase() ? "" : `${k.device} is ${seen}.`;
  },
  topic(c, k) {
    const why = happen(c, k);
    if (why) return why;
    const broker = c.net.node(k.device).broker;
    if (!broker) return `${k.device} is not running an MQTT broker.`;
    const seen = broker.last.get(String(k.topic));
    if (seen === undefined) return `No message on ${k.topic} has reached ${k.device}.`;
    return seen === String(k.value) ? "" : `The last message on ${k.topic} is "${seen}".`;
  },
  web(c, k) {
    const url = /^(?:http(s?):\/\/)?([A-Za-z0-9._-]+)(?::(\d{1,5}))?(\/[^\s]*)?$/.exec(String(k.url));
    const tls = !!url?.[1], port = +(url?.[3] || (tls ? 443 : 80));
    if (!url || port > 65535) return `"${k.url}" is not a web address.`;
    const why = noAddress(c, k.from);
    if (why) return why;
    const r = act(c.net, {do: "tcp", src: k.from, dst: url[2], port, http: url[4] || "/", body: true, ...(tls ? {tls: true} : {})});
    if (!r.status) return `${k.from} could not open ${k.url}${because(r)}.`;
    const blocked = r.status === 403 && r.body.startsWith("Page blocked");
    if (k.result === "the web filter blocks it") return blocked ? "" : `${k.url} is not blocked.`;
    if (blocked) return `The web filter blocks ${k.url}.`;
    if (r.status !== 200) return `${k.url} answered with error ${r.status}.`;
    if (k.result === "two visits get different pages") {
      const again = act(c.net, {do: "tcp", src: k.from, dst: url[2], port, http: url[4] || "/", body: true, ...(tls ? {tls: true} : {})});
      if (again.status !== 200) return `${k.from} could not open ${k.url} a second time${because(again)}.`;
      if (again.body === r.body) return `${k.from} got the same page twice from ${k.url}: the same copy answered both visits.`;
    }
    return !k.contains || r.body.includes(k.contains) ? "" : `${k.url} loads, but it does not say "${k.contains}".`;
  },
  connect(c, k) {
    const positive = k.reach !== false, number = +k.port;
    const t = target(c, k);
    if (t.seen) return t.seen;
    const why = noAddress(c, k.from) || (!positive && nobody(c, t.to));
    if (why) return why;
    const scan = (net, dst) => act(net, {do: "scan", src: k.from, dst, ports: String(number)});
    const r = scan(c.net, t.to), found = r.ok ? r.results[0].state : "";
    if (positive) {
      if (!r.ok) return `Could not reach ${t.to} (${pduMod.errorWords(r.error)}).`;
      return found === "open" || found === "closed" && k.refusal ? "" : found === "closed" ? `${t.to} refused the connection on port ${number}.` : `No answer from ${t.to} on port ${number}.`;
    }
    if (found === "open") return `${t.shown} accepted the connection on port ${number}.`;
    // A refusal comes from the far end, so the path to it works.
    if (found === "closed") return k.refusal ? `${t.shown} answered on port ${number}, so traffic gets through to it.` : "";
    return blockedBy(c, k, t, (o, dst) => { const again = scan(o.net, dst); return again.ok && again.results[0].state !== "filtered"; }, r);
  },
  lookup(c, k) {
    const r = act(c.net, {do: "nslookup", src: k.from, name: String(k.name), ...(blank(k.server) ? {} : {server: String(k.server)})});
    if (!r.ok) return `${k.from} could not look up ${k.name}: ${r.error}.`;
    return blank(k.address) || r.address === k.address ? "" : `${k.name} is ${r.address}.`;
  },
  address(c, k) {
    const only = blank(k.port) ? null : resolvePort(c.spec, k.device, k.port);
    const s = c.state(k.device);
    const rows = [...(s.interfaces || []).map(i => ({name: i.name, address: i.address, dhcp: !!i.dhcp})),
      ...(s.addresses6 || []).flatMap(a => a.addresses.map(x => ({name: a.interface, address: x.address, dhcp: !!x.dhcp6})))].filter(r => r.address && (!only || r.name === only));
    const where = only ? `${k.device} ${only}` : k.device;
    if (!rows.length) return `${where} has no address.`;
    const wanted = blank(k.address) ? "" : canonAddress(k.address);
    const matching = rows.filter(r => !wanted || canonAddress(r.address) === wanted || (!wanted.includes("/") && canonIp(r.address.split("/")[0]) === wanted));
    if (!matching.length) return `${where} has ${rows.map(r => r.address).join(" and ")}.`;
    return k.dhcp && !matching.some(r => r.dhcp) ? `The address of ${where} was typed in, not received from DHCP.` : "";
  },
  vlan(c, k) {
    const sw = c.net.node(k.device), id = +k.vlan;
    const exists = sw.vlanDb ? sw.vlanDb.exists(id) : id === 1 || (c.state(k.device).interfaces || []).some(i => sw.vlans && sw.ifaces[i.name] && sw.vcfg(i.name).member.has(id)) || !!sw.svi(id);
    if (!exists) return `There is no VLAN ${id} on ${k.device}.`;
    if (sw.vlanDb && !sw.vlanDb.active(id)) return `VLAN ${id} on ${k.device} is not active.`;
    if (blank(k.name)) return "";
    const name = sw.vlanDb?.name(id) ?? nodeOf(c.spec, k.device).vlanNames?.[id] ?? "";
    return name.toLowerCase() === String(k.name).toLowerCase() ? "" : `VLAN ${id} on ${k.device} is named ${name || "nothing"}.`;
  },
  access(c, k) {
    const port = resolvePort(c.spec, k.device, k.port), {sw, name} = sameVlans(c, k.device, port), id = +k.vlan;
    if (operating(sw, name) === "trunk") return `${k.device} ${port} is a trunk.`;
    const pvid = sw.vlans ? sw.vcfg(name).pvid : 1;
    if (pvid !== id) return `${k.device} ${port} is in VLAN ${pvid}.`;
    if (k.set && nodeOf(c.spec, k.device).vlans?.[name]?.mode !== "access") return `${k.device} ${port} is not set with switchport mode access.`;
    return !sw.vlans || sw.vcfg(name).member.has(id) ? "" : `VLAN ${id} is not active on ${k.device}.`;
  },
  trunk(c, k) {
    const port = resolvePort(c.spec, k.device, k.port), {sw, name} = sameVlans(c, k.device, port);
    if (operating(sw, name) !== "trunk") return `${k.device} ${port} is not a trunk.`;
    const missing = blank(k.vlans) ? [] : vlanList(k.vlans).filter(id => !sw.vcfg(name).member.has(id));
    return missing.length ? `${k.device} ${port} does not carry VLAN ${missing.join(", ")}.` : "";
  },
  port(c, k) {
    const port = resolvePort(c.spec, k.device, k.port), s = c.state(k.device);
    const i = (s.interfaces || []).find(x => x.name === port);
    const status = i?.status ?? "down";
    const disabled = (s.errdisabled || []).find(e => e.port === port);
    if (k.state === "up") return status === "up" && !disabled ? "" : `${k.device} ${port} is ${disabled ? "err-disabled" : status === "admin-down" ? "shut down" : "down"}.`;
    if (k.state === "down") return status === "up" ? `${k.device} ${port} is up.` : "";
    if (k.state === "err-disabled") return disabled ? "" : `${k.device} ${port} is not err-disabled.`;
    const sw = c.net.node(k.device);
    if (k.state === "in a port-channel") {
      const channel = (s.lacp || []).find(x => x.members.some(m => m.port === port));
      if (!channel) return `${k.device} ${port} is not in a port-channel.`;
      return channel.members.find(m => m.port === port).aggregated ? "" : `${k.device} ${port} is not carrying traffic for ${channel.name}.`;
    }
    const name = sw.memberOf?.get(port)?.name || port;
    const roles = treePorts(s).filter(p => p.port === name);
    if (status !== "up") return `${k.device} ${port} is down.`;
    if (!roles.length) return k.state === "forwarding" ? "" : `${k.device} ${port} is forwarding.`;
    const blocked = roles.every(p => p.state === "blocking" || p.state === "discarding");
    if (k.state === "forwarding") return roles.every(p => p.state === "forwarding") ? "" : `${k.device} ${port} is ${roles[0].state}.`;
    return blocked ? "" : `${k.device} ${port} is ${roles.find(p => p.state !== "blocking" && p.state !== "discarding").state}.`;
  },
  route(c, k) {
    const s = c.state(k.device), want = canonPrefix(k.prefix);
    const all = [...(s.routes || []), ...(s.routes6 || [])];
    const found = all.filter(r => canonPrefix(r.prefix) === want);
    if (!found.length && (blank(k.protocol) || k.protocol === "static") && all.some(r => canonPrefix(r.prefix) === (want.includes(":") ? "::/0" : "0.0.0.0/0")))
      return `${k.device} has no route to ${k.prefix}. Its default route does not count here.`;
    if (!found.length) return `${k.device} has no route to ${k.prefix}.`;
    const protocol = blank(k.protocol) ? null : k.protocol;
    const right = found.filter(r => !protocol || r.protocol === protocol || r.protocol.startsWith(protocol));
    if (!right.length) return `${k.device} learned ${k.prefix} from ${found[0].protocol}.`;
    return blank(k.via) || right.some(r => r.nextHop && canonIp(r.nextHop) === canonIp(String(k.via))) ? "" : `${k.device} sends ${k.prefix} to ${right[0].nextHop || right[0].interface}.`;
  },
  neighbor(c, k) {
    const s = c.state(k.device), name = protocolName[k.protocol];
    const theirs = new Set(c.addresses(k.neighbor)), names = new Set([k.neighbor, nodeOf(c.spec, k.neighbor).hostname].filter(Boolean).map(x => x.toLowerCase()));
    const byName = x => names.has(String(x || "").split(".")[0].toLowerCase());
    if (k.protocol === "cdp" || k.protocol === "lldp") {
      const list = k.protocol === "cdp" ? s.cdp?.neighbors : s.lldp?.neighbors;
      return (list || []).some(n => byName(n.deviceId ?? n.sysName)) ? "" : `${k.device} has no ${name} neighbor called ${k.neighbor}.`;
    }
    const found = k.protocol === "bgp" ? (s.bgp?.neighbors || []).find(n => theirs.has(n.ip)) : (s[k.protocol]?.neighbors || []).find(n => theirs.has(n.address));
    if (!found) return `${k.device} has no ${name} neighbor at ${k.neighbor}.`;
    const state = found.state;
    if (k.protocol === "ospf" && !["Full", "2-Way"].includes(String(state).split("/")[0])) return `The OSPF neighbor ${k.neighbor} is in state ${state}.`;
    if (k.protocol === "bgp" && state !== "Established") return `The BGP session with ${k.neighbor} is ${state}.`;
    return "";
  },
  root(c, k) {
    const s = c.state(k.device), id = +k.vlan, tree = s.stp?.perVlan ? s.stp.vlans[id] : s.stp;
    if (!tree) return `${k.device} runs no spanning tree for VLAN ${id}.`;
    return tree.isRoot ? "" : `${k.device} is not the root for VLAN ${id}.`;
  },
  hsrp(c, k) {
    const groups = (c.state(k.device).hsrp || []).filter(g => blank(k.group) || g.group === +k.group);
    if (!groups.length) return `${k.device} has no HSRP group${blank(k.group) ? "" : ` ${k.group}`}.`;
    return groups.some(g => g.state === k.state) ? "" : `${k.device} is ${groups[0].state}.`;
  },
  file(c, k) {
    const n = c.net.spec.nodes.find(x => x.name === k.device), name = String(k.name);
    return [n.flash, n.services?.tftp?.files, n.services?.ftp?.files].some(files => own(files || {}, name)) ? "" : `${k.device} has no file called ${name}.`;
  },
  duplex(c, k) {
    const link = c.net.node(k.device).ifaces[resolvePort(c.spec, k.device, k.port)]?.link;
    return link?.up && !link.duplexMismatch ? "" : "Check the link and the duplex at both ends.";
  },
  switchPort(c, k) {
    const connected = c.spec.links.some(([a,b]) => {
      const peer = a.startsWith(k.device + ":") ? b : b.startsWith(k.device + ":") ? a : "";
      const [name, port] = peer.split(":");
      return nodeOf(c.spec, name)?.kind === "switch" && resolvePort(c.spec, name, port) === resolvePort(c.spec, name, k.socket);
    });
    return connected ? "" : `Connect ${k.device} to ${k.socket} on the switch.`;
  },
  serverLogin(c, k) {
    const m = nodeOf(c.spec, k.device).management;
    const methods = m?.aaa?.login?.[m.vty?.authList ?? "default"];
    // A server group first, the local accounts behind it, and never "none" (which lets anyone in).
    return m?.rsa && m.aaa?.newModel && ["radius","tacacs+"].includes(methods?.[0]) && methods.includes("local") && !methods.includes("none")
      ? "" : "Check the SSH keys and the login methods used by the remote lines.";
  },
  config(c, k) {
    const iosForm = line => {
      const m = /^((?:access-list \d+ |\d+ )?)(permit|deny) (.+)$/.exec(line);
      if (!m) return line;
      const [, head, action, match] = m, number = /^access-list (\d+)/.exec(head)?.[1];
      try {
        const standard = number ? +number < 100 : !/^(ip|icmp|tcp|udp|gre|esp) /.test(match);
        return (head + iosRuleText(listRule(action, match, standard), standard)).toLowerCase();
      } catch { return line; }
    };
    const b = c.backend, ports = b.ports(k.device), kind = b.kind(k.device);
    // Spacing, capital letters, "int" for "interface" and the way an IPv6 address is written do not matter.
    const squash = s => String(s).trim().replace(/\s+/g, " ").toLowerCase().split(" ")
      .map((word, i) => i === 0 && word.length >= 3 && "interface".startsWith(word) ? "interface" : word.includes(":") ? canonAddress(word) : word).join(" ")
      .replace(/^interface (?:po|port-channel) ?(?=\d+$)/, "interface port-channel");
    // Compare credentials in the selected block without folding the case of names or passwords.
    const credential = k.exact && /^(ftp user |mail user |(?:radius|tacacs) (?:user|client) |key |dot1x supplicant |username )/.test(k.line);
    const expected = credential && k.line.replace(/^(username \S+ privilege \d+ secret )([^ ]+)$/, (_, head, value) => head + "digest " + wire.credentialDigest(value));
    let section = "";
    const lines = runningConfig(b.getConfig(k.device), {kind, ports, forChecks: true}).split("\n").map(line => {
      if (!/^\s/.test(line)) section = squash(line);
      // A scrypt account has a salted hash: a line asking for its password is matched by trying that password.
      const asked = credential && /^(username \S+ privilege \d+ secret )([^ ]+)$/.exec(k.line);
      if (asked && line.startsWith(asked[1] + "9 ") && wire.matchesCredential({secret: line.slice(asked[1].length + 2)}, undefined, asked[2])) line = expected;
      return {line, text: squash(line), section};
    });
    let want = squash(k.line)
      .replace(/^spanning-tree bpdu-guard$/, "spanning-tree bpduguard enable")
      .replace(/^spanning-tree root-guard$/, "spanning-tree guard root")
      .replace(/^service ntp(?= |$)/, "ntp master")
      .replace(/^logging (?=\d+\.)/, "logging host ");
    // A layer 2 switch prints its gateway as `ip default-gateway`; every other device but a router prints it as a default route.
    if (models.isLayer2(nodeOf(c.spec, k.device))) want = want.replace(/^ip route 0\.0\.0\.0 0\.0\.0\.0(?= |$)/, "ip default-gateway");
    else if (kind !== "router") want = want.replace(/^ip default-gateway(?= |$)/, "ip route 0.0.0.0 0.0.0.0");
    // An access-list line may be written in any form the command line takes (port names, a prefix in place of a wildcard).
    const wants = [want, iosForm(want)];
    const matches = (l, w) => {
      const same = (a, b) => a === b || !k.exact && a.startsWith(b + " ");
      if (same(l.text, w)) return true;
      const actual = networkLine(l.text, l.section), wanted = actual && networkLine(w, l.section);
      if (!wanted) return false;
      // With no area written, a whole-line check means area 0 (which used to be left out); otherwise any area will do.
      const area = wanted.area ?? (k.exact ? 0 : null);
      if (area !== null && area !== (actual.area ?? 0)) return false;
      if (actual.net === wanted.net) return true;
      // "This address must not be in OSPF" also catches a wider network that takes it in.
      return !!k.absent && !k.exact && l.section.startsWith("router ospf") && wanted.bits === 32 && actual.bits !== undefined
        && networkOf(wanted.address, actual.bits) === actual.address;
    };
    const has = block => block.some(l => credential
      ? l.line.trim() === expected || expected.startsWith("dot1x supplicant ") &&
        l.line.trim() === expected.replace(/ password (\S+)$/, (_, value) => " password 7 " + wire.obscurePassword(value)) || expected.startsWith("key ") && l.line.trim() === "key 7 " + wire.obscurePassword(expected.slice(4))
      : wants.some(w => matches(l, w)));
    const where = under => blank(under) ? "" : ` under ${under}`;
    const verdict = (block, under) => has(block) === !k.absent ? ""
      : k.absent && want === "no ip routing" ? `IP forwarding is off on ${k.device}.`
      : k.absent && want === "balancer sticky" ? `${k.device} sends the same client back to the same copy every time.`
      : !k.absent && /^balancer server [\d.]+$/.test(want) ? `${want.split(" ")[2]} is missing from the server pool on ${k.device}.`
      : k.absent ? `The setting is still in ${k.device}'s configuration${where(under)}.` : `The setting is not in ${k.device}'s configuration${where(under)}.`;
    const exclude = /^ip dhcp excluded-address ([\d.]+) ([\d.]+)$/.exec(want);
    if (exclude && !k.exact && !k.absent) {
      let next = ipToInt(exclude[1]);
      const intervals = lines.map(l => /^ip dhcp excluded-address ([\d.]+)(?: ([\d.]+))?$/.exec(l.text))
        .filter(Boolean).map(([,a,b]) => [ipToInt(a), ipToInt(b || a)]).sort(([a],[b]) => a-b);
      for (const [a,b] of intervals) if (a <= next) next = Math.max(next, b+1);
      if (next > ipToInt(exclude[2])) return "";
    }
    if (blank(k.under)) return verdict(lines);
    // "policy-map WAN > class VOICE": the lines under `class VOICE` where that is itself under `policy-map WAN`.
    const [top, ...inner] = String(k.under).split(/\s+>\s+/);
    const heading = squash(top), names = /^interface (.+)$/.exec(heading);
    // "interface fa0/1, fa0/2" means each of those interfaces.
    const headings = !names ? [{text: heading}] : names[1].split(",").map(x => x.replace(/^\s*interface /, "").replace(/ /g, ""))
      .filter(Boolean).map(x => ({written: x, text: squash(`interface ${(resolvePort(c.spec, k.device, x) || x).toLowerCase()}`)}));
    for (const {text: one, written} of headings) {
      const list = /^ip access-list (?:(?:standard|extended) )?(\S+)$/.exec(one);
      // A heading can appear more than once (router settings are printed in two places), so every block under it counts.
      let inside = false, found = false;
      let block = lines.filter(l => {
        if (/^\s/.test(l.line)) return inside;
        // Remote lines 0 to 4 are among lines 0 to 15.
        // A class map named without match-any or match-all is either.
        const anyMap = /^class-map (?!match-)(\S+)$/.exec(one);
        inside = !!anyMap && /^class-map match-(any|all) /.test(l.text) && l.text.split(" ")[2] === anyMap[1] || one === "radius server *" && l.text.startsWith("radius server ") || l.text === one || !!list && [`ip access-list standard ${list[1]}`, `ip access-list extended ${list[1]}`].includes(l.text) || l.text.replace(/ /g, "") === one.replace(/ /g, "") || one === "line vty 0 4" && l.text === "line vty 0 15" || one === "router ospf" && /^router ospf \d+$/.test(l.text);
        found ||= inside;
        return false;
      });
      let label = headings.length > 1 ? `interface ${written}` : top;
      for (const next of inner) {
        const wanted = squash(next);
        let depth = null, there = false;
        block = block.filter(l => {
          const indent = l.line.length - l.line.trimStart().length;
          if (depth !== null && indent > depth) return true;
          depth = l.text === wanted ? indent : null;
          there ||= depth !== null;
          return false;
        });
        found &&= there;
        label = `${next} in ${label}`;
      }
      if (!found) return `"${label}" is not in ${k.device}'s configuration.`;
      const seen = verdict(block, label);
      if (seen) return seen;
      if (k.only && !block.every(l => wants.some(w => matches(l, w)))) return `${label} on ${k.device} has another line besides the one it needs.`;
    }
    return "";
  },
  cable(c, k) {
    const between = `between ${k.device} and ${k.peer}`, ends = l => l.slice(0, 2).map(r => r.slice(0, r.indexOf(":")));
    const status = c.net.linkStatus(), seen = [];
    c.spec.links.forEach((l, i) => {
      const [a, b] = ends(l);
      if (a === k.device && b === k.peer || a === k.peer && b === k.device) seen.push(cableProblem(c, k, l, status[i], between));
    });
    // any one cable between the two that meets the check will do
    return !seen.length ? `There is no cable ${between}.` : seen.includes("") ? "" : seen[0];
  },
  saved(c, k) {
    const saved = c.backend.showStartup(k.device), now = runningConfig(c.backend.getConfig(k.device), {kind: c.backend.kind(k.device), ports: c.backend.ports(k.device)});
    // A device that has never been saved has no startup configuration of its own.
    return Object.hasOwn(nodeOf(c.spec, k.device), "startupConfig") && saved.json !== null && saved.text === now ? "" : `The configuration of ${k.device} is not saved. A restart would lose changes.`;
  },
  register: (c, k) => nodeOf(c.spec, k.device).configRegister === "0x2142" ? `The configuration register of ${k.device} is 0x2142, so it starts without its saved configuration.` : "",
};

/** What the cable `l` still lacks for the check `k`, in words, or "". */
function cableProblem(c, k, l, status, between) {
  const o = isObj(l[3]) ? l[3] : {}, the = `The cable ${between}`, set = "Set it under Type and length on the cable.";
  const [a, b] = l.slice(0, 2).map(ref => ({ref, node: nodeOf(c.spec, ref.slice(0, ref.indexOf(":")))}));
  const info = cableMod.analyzeCable(a, b, o), want = key => !blank(k[key]);
  const made = o.cable === "dac" ? "twinax" : {copper: "twisted pair", fiber: "fiber", coax: "coax", catv: "coaxial TV", phone: "telephone", pon: "fiber"}[info.media] ?? info.media;
  if (want("media") && made !== k.media) return `${the} is ${made}, not ${k.media}.`;
  if (want("length") && o.length === undefined) return `${the} has no length yet. ${set}`;
  if (want("length") && o.length < +k.length) return `${the} is set to ${o.length} m, and this run is ${+k.length} m.`;
  if ((want("category") || k.unshielded) && made !== "twisted pair") return `${the} is ${made}, not twisted pair.`;
  if ((want("fiber") || k.module || k.modules) && made !== "fiber") return `${the} is ${made}, not fiber.`;
  if (k.named && !["twisted pair", "fiber"].includes(made)) return `${the} is ${made}. Choose twisted pair or fiber.`;
  if (k.named && made === "twisted pair" && !o.category) return `${the} has no category yet. ${set}`;
  if (k.named && made === "fiber" && !o.fiber) return `${the} has no fiber type yet. ${set}`;
  if (k.unshielded && o.shielded) return `${the} is shielded. The plan calls for unshielded twisted pair (UTP).`;
  if ((k.module || k.modules) && !(o.transceivers?.[0] && o.transceivers[1])) return `${the} needs a transceiver given at both ends. ${set}`;
  // the reason without the two port names in front of it: the sentence names the devices already
  if (!status.up) return `${the} is down${status.reason ? `: ${status.reason.replace(/^\S+–\S+: /, "")}` : ""}.`;
  for (const [key, label] of [["category", "category"], ["fiber", "fiber type"]])
    if (want(key) && o[key] !== k[key]) return o[key] ? `${the} is ${cableLabel(o[key])}, not ${cableLabel(k[key])}.` : `${the} has no ${label} yet. ${set}`;
  if (k.module && o.transceivers.some(t => t !== k.module))
    return `${the} needs ${k.module.toUpperCase()} modules at both ends. Check them under Type and length.`;
  return want("connector") && info.facts.connector !== k.connector ? `${the} has ${info.facts.connector} connectors, not ${k.connector}.` : "";
}

/** "access" or "trunk": what the port is doing now (negotiation included). */
const operating = (sw, port) => !sw.vlans ? "access" : sw.dtp ? sw.dtp.oper(port) : sw.vlans[port]?.mode === "trunk" || sw.vlans[port]?.trunk ? "trunk" : "access";

/** Spanning-tree port entries of a device, over every VLAN it runs a tree for. */
const treePorts = s => {
  const trees = !s.stp ? [] : s.stp.perVlan ? Object.values(s.stp.vlans) : [s.stp];
  return trees.flatMap(t => Object.entries(t.ports).map(([port, p]) => ({port, ...p})));
};

/** Is something still on its way: a port on the way to forwarding or still being authenticated, or a routing neighbor being formed? */
function settling(c) {
  c.forget();
  for (const n of c.spec.nodes) {
    // A port still waiting to hear who is connected (802.1X, then the MAC address).
    if ([...(c.net.node(n.name).dot1x?.ports.values() ?? [])].flatMap(p => [...p.sessions.values()]).some(x => ["waiting", "authenticating"].includes(x.status))) return true;
    const s = c.state(n.name);
    if (treePorts(s).some(p => p.state === "listening" || p.state === "learning")) return true;
    if ([...(s.ospf?.neighbors || []), ...(s.ospf6?.neighbors || [])].some(x => !["Full", "2-Way"].includes(String(x.state).split("/")[0]))) return true;
  }
  return false;
}

// ---------------------------------------------------------------- the run

/** A copy of the network with a bound on the events it may process: past it every call throws. */
function copyNetwork(spec, cut, layout) {
  const net = specMod.loadSpec(spec);
  net.stormBound = true;
  if (layout) net.wireless.setLayout(layout);
  net.syncAdmin(cut);
  const run = net.run.bind(net);
  net.run = (until, stop, maxEvents = Infinity, pad) => run(until, stop, Math.max(1, Math.min(maxEvents, EVENT_BUDGET - net.events)), pad);
  return net;
}

/** Let the copy run to `until`, a few thousand events at a time, handing control back between them. */
function* advance(net, until) {
  for (let more = true; more;) {
    let n = 0;
    more = false;
    net.run(until, () => (more = ++n >= CHUNK));
    net.trace.length = 0;
    yield;
  }
}

/** The same network with everything that filters or separates traffic taken away; `flat` also puts every access port in one VLAN. */
function withoutRules(spec, flat) {
  const open = JSON.parse(JSON.stringify(spec));
  for (const n of open.nodes) {
    for (const key of ["portSecurity", "dhcpSnooping", "dot1x", "errdisable", "stormControl", "monitor"]) delete n[key];
    for (const opts of Object.values(n.portOptions || {})) delete opts.protected;
    // A firewall forwards nothing without zones, so its ports are all put in one, where traffic passes.
    if (n.services?.hostFirewall) delete n.services.hostFirewall;
    if (n.model === "FW" || n.firewall) n.firewall = {zones: Object.fromEntries(portNames(spec, n.name).map(p => [p, "open"]))};
    if (isObj(n.acl)) delete n.acl.bind;
    if (isObj(n.acl6)) delete n.acl6.bind;
    if (flat && n.kind === "switch" && isObj(n.vlans)) for (const p of Object.values(n.vlans)) if (p?.mode !== "trunk" && !p?.trunk) { p.access = 1; delete p.voice; }
  }
  return open;
}

/** Long enough for a port to give up on a sign-in and try the MAC address. */
const DOT1X_SECONDS = 30;

/** Start a copy and let it settle. */
function* start(spec, cut, layout, settleSeconds) {
  const net = copyNetwork(spec, cut, layout);
  const settle = settleSeconds ?? Math.max(convergeTime(spec), spec.nodes.some(n => n.ospf6) ? 50 : 0);
  net._start();
  yield* advance(net, settle);
  if (settleSeconds === null) dhcpMod.dhcpWarmup(net, {max: settle ? 70 : 10});
  // 802.1X ports ask who is connected as soon as they come up, maybe before the server can be reached.
  // Whoever was turned away then asks again now that the network is up.
  if (settleSeconds === null) {
    let again = false;
    for (const n of spec.nodes) {
      const dot1x = net.node(n.name).dot1x;
      // Access given only because no server answered yet is asked about again too: the password may be wrong.
      for (const p of dot1x ? [...dot1x.ports.values()] : []) if ([...p.sessions.values()].some(x => x.status !== "authorized" || x.via === "critical")) { dot1x.clear(p.port); again = true; }
    }
    if (again) yield* advance(net, net.time + DOT1X_SECONDS);
  }
  return context(spec, net, cut);
}

/** Text from a project file, safe to show on a page or a terminal. */
const printable = value => value.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");
const short = (value, max) => typeof value === "string" ? printable(value.slice(0, max)) : "";

/** The work of checkSteps. `settleSeconds` / `extra` shorten the waiting (tests). */
function* steps(source, {cut = new Set(), layout = null, settleSeconds = null, extra = [20, 45]} = {}) {
  const list = source?.checks;
  if (list === undefined) return [];
  if (!Array.isArray(list)) return [{text: "Checks", hint: "", status: "broken", seen: "The checks in this file are not a list."}];
  const results = list.slice(0, MAX_CHECKS).map((check, i) => ({
    text: short(check?.text, MAX_TEXT).trim() || `Check ${i + 1}`, hint: short(check?.hint, MAX_HINT), status: "broken", seen: "",
  }));
  if (list.length > MAX_CHECKS) results.push({text: "More checks", hint: "", status: "broken", seen: `Only the first ${MAX_CHECKS} checks are run.`});
  const all = (status, seen) => results.map((r, i) => i < MAX_CHECKS ? {...r, status, seen} : r);

  let spec;
  try { spec = JSON.parse(JSON.stringify({...source, checks: undefined})); } catch { return all("broken", "This network could not be copied."); }
  if (!specMod.validateSpec(spec).ok) return all("broken", "The network has a configuration problem. Fix it, then check again.");

  const pending = [];
  results.forEach((r, i) => {
    if (i >= MAX_CHECKS) return;
    const why = checkProblem(list[i], spec);
    if (why) r.seen = why; else pending.push(i);
  });
  if (!pending.length) return results;

  const down = new Set(cut);
  let net, c, flooded = false;
  const attempt = i => {
    const r = results[i];
    if (flooded) { r.status = "no"; r.seen = FLOODED; return; }
    try {
      c.forget();
      r.seen = TESTS[list[i].type](c, list[i]);
      r.status = r.seen ? "no" : "done";
    } catch (e) {
      if (e instanceof CannotRun) { r.status = "broken"; r.seen = e.message; }
      else if (/event limit/.test(e.message)) { flooded = true; r.status = "no"; r.seen = FLOODED; }
      else { r.status = "broken"; r.seen = "This check could not be run on this network."; }
    }
  };
  try {
    c = yield* start(spec, down, layout, settleSeconds);
    net = c.net;
  } catch (e) {
    if (!/event limit/.test(e.message)) return all("broken", "This network could not be started.");
    // A storm from the start: there is nothing sensible to test.
    return results.map((r, i) => pending.includes(i) ? {...r, status: "no", seen: FLOODED} : r);
  }
  // Checks that must fail are compared with copies that have no rules (blockedBy).
  c.open = [];
  if (pending.some(i => ["ping", "connect"].includes(list[i].type) && list[i].reach === false)) for (const flat of [false, true]) {
    try {
      const bare = withoutRules(spec, flat);
      if (specMod.validateSpec(bare).ok) c.open.push(yield* start(bare, down, layout, settleSeconds));
    } catch { /* without this copy a failure is not counted */ }
  }

  for (const i of pending) { attempt(i); yield; }
  // A check that failed may only have been early: give the network longer, then say so if it is still changing.
  for (const seconds of extra) {
    const failed = pending.filter(i => results[i].status === "no");
    if (!failed.length || flooded) break;
    try {
      if (!settling(c)) break;
      yield* advance(net, net.time + seconds);
      for (const o of c.open) yield* advance(o.net, o.net.time + seconds);
    } catch (e) { if (!/event limit/.test(e.message)) break; flooded = true; }
    for (const i of failed) { attempt(i); yield; }
  }
  if (!flooded && pending.some(i => results[i].status === "no")) {
    let busy = false;
    try { busy = settling(c); } catch { /* keep the failures as they are */ }
    if (busy) for (const i of pending) if (results[i].status === "no") { results[i].status = "wait"; results[i].seen = SETTLING; }
  }
  // A quiet check says only that it is not done: what was seen would name what the student is there to find.
  for (const i of pending) if (list[i].quiet === true && results[i].status === "no" && results[i].seen !== FLOODED) results[i].seen = "";
  return results;
}

const WORST = ["done", "wait", "no", "broken"];

/**
 * The rows to show for `list`: quiet checks with the same sentence are one line, done when all of them are. `rows` has one
 * entry for each check, in the same order (results, or the sentences before a run).
 */
export function mergeRows(list, rows) {
  const out = [], bySentence = new Map();
  rows.forEach((row, i) => {
    const at = list[i]?.quiet === true ? bySentence.get(row.text) : undefined;
    if (at === undefined) { if (list[i]?.quiet === true) bySentence.set(row.text, out.length); out.push(row); }
    else if (WORST.indexOf(row.status) > WORST.indexOf(out[at].status)) out[at] = {...out[at], status: row.status, seen: row.seen};
  });
  return out;
}

/** The run as a generator, so a page can stay responsive: it yields between pieces of work and returns the results. */
export function* checkSteps(source, opts) {
  return (yield* steps(source, opts)).map(r => ({...r, seen: printable(r.seen)}));
}

export function runPracticeChecks(spec, opts) {
  const steps = checkSteps(spec, opts);
  for (;;) { const s = steps.next(); if (s.done) return s.value; }
}

/** The same run without holding up the page for more than one piece of work at a time. */
export async function runPracticeChecksSlowly(spec, opts) {
  const steps = checkSteps(spec, opts);
  for (let last = Date.now(); ;) {
    const s = steps.next();
    if (s.done) return s.value;
    // Pieces under what a person notices: shorter ones leave the checks waiting while a large network runs beside them.
    if (Date.now() - last > 90) { await new Promise(resolve => setTimeout(resolve, 0)); last = Date.now(); }
  }
}

/** Draft practice checks from observed state. Use the same bounded start and
 * final tests as Check my work, including its baseline for blocked traffic. */
export function suggestChecks(source, options = {}) {
  const spec = structuredClone({...source, checks: undefined});
  if (!specMod.validateSpec(spec).ok) return [];
  const boot = start(spec, new Set(options.cut), options.layout, options.settleSeconds ?? null);
  let step;
  do { step = boot.next(); } while (!step.done);
  const {pings, others} = observedChecks(spec, step.value);
  const run = checks => runPracticeChecks({...source, checks}, options);
  if (pings.length) run(pings).forEach((r, i) => {
    const k = pings[i];
    if (r.status === "no") Object.assign(k, {reach: false, text: k.from + " cannot ping " + k.to});
  });
  const sentences = new Set();
  let list = [...pings, ...others].filter(check => {
    if (sentences.has(check.text)) return false;
    sentences.add(check.text);
    return true;
  }).slice(0, MAX_CHECKS);
  // Removing a probe may remove traffic that helped a later probe succeed.
  while (list.length) {
    const results = run(list);
    const passed = list.filter((_, i) => results[i].status === "done");
    if (passed.length === list.length) break;
    list = passed;
  }
  return list;
}

function observedChecks(spec, c) {
  const visible = spec.nodes.filter(n => !homeRouterOfPart(spec, n.name));
  const pairs = new Set();
  const ends = new Set(), owners = new Map(), subnets = new Map();
  const pings = [], leases = [], services = [], peers = [], roles = [], channels = [], ports = [], routes = [];
  for (const n of visible) {
    const device = n.name, s = c.state(device);
    for (const ip of c.addresses(device)) owners.set(ip, device);
    if (["host", "server"].includes(n.kind)) {
      ends.add(device);
      const address = s.interfaces?.find(i => i.address)?.address ?? s.addresses6?.flatMap(a => a.addresses)[0]?.address;
      if (address) {
        const key = canonPrefix(address);
        if (!subnets.has(key)) subnets.set(key, device);
      }
    }
    if (s.interfaces?.some(i => i.dhcp && i.address) || s.addresses6?.some(a => a.addresses.some(x => x.dhcp6)))
      leases.push({type: "address", device, dhcp: true, text: device + " gets an address from DHCP"});
    for (const {group, state} of s.hsrp || [])
      roles.push({type: "hsrp", device, group, state, text: device + " has the expected role in HSRP group " + group});
    for (const channel of s.lacp || []) for (const {port, aggregated} of channel.members)
      if (aggregated) channels.push({type: "port", device, port, state: "in a port-channel", text: device + " " + port + " carries traffic in a port channel"});
    for (const r of [...s.routes || [], ...s.routes6 || []]) {
      const protocol = ["ospf", "eigrp", "bgp", "rip"].find(p => r.protocol.startsWith(p));
      if (protocol) routes.push({type: "route", device, protocol, prefix: r.prefix, text: device + " learns a route to " + r.prefix});
    }
  }
  // A device target follows the address it gets when the student runs the check.
  const hosts = [...subnets.values()];
  for (let i = 0; i < hosts.length && pings.length < MAX_CHECKS; i++)
    for (let j = i + 1; j < hosts.length && pings.length < MAX_CHECKS; j++) {
      const from = hosts[i], to = hosts[j];
      pings.push({type: "ping", from, to, text: from + " can ping " + to});
    }
  for (const n of visible) {
    const device = n.name, s = c.state(device);
    for (const protocol of ["ospf", "eigrp", "bgp"]) for (const row of s[protocol]?.neighbors || []) {
      const neighbor = owners.get(row.ip ?? row.address);
      if (!neighbor) continue;
      const pair = JSON.stringify([protocol, ...[device, neighbor].sort()]);
      if (pairs.has(pair)) continue;
      pairs.add(pair);
      peers.push({type: "neighbor", device, protocol, neighbor, text: device + " and " + neighbor + " are " + protocolName[protocol] + " neighbors"});
    }
    if (!n.services) continue;
    const from = [...ends].find(x => x !== device);
    if (from) {
      const url = c.addresses(device)[0];
      if (!url) continue;
      if (n.services.http || n.services.tcp?.[80] === "http")
        services.push({type: "web", from, url, result: "the page loads", text: from + " can open the page on " + device});
      for (const [name, address] of Object.entries(n.services.dns || {}).slice(0, 5))
        services.push({type: "lookup", from, name, address, server: url, text: from + " can look up " + name});
    }
  }
  for (const link of spec.links) for (const i of [0, 1]) {
    const [device, port] = link[i].split(":");
    if (nodeOf(spec, device)?.kind !== "switch" || homeRouterOfPart(spec, device)) continue;
    const {sw, name} = sameVlans(c, device, port);
    const other = link[1 - i].split(":")[0];
    if (operating(sw, name) === "trunk")
      ports.push({type: "trunk", device, port, text: device + " " + port + " is a trunk"});
    else if (ends.has(other) && sw.vlans && sw.vcfg(name).pvid !== 1)
      ports.push({type: "access", device, port, vlan: sw.vcfg(name).pvid, text: other + " is in the expected VLAN on " + device});
  }
  return {pings, others: [...leases, ...services, ...peers, ...roles, ...channels, ...ports, ...routes]};
}
