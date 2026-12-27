// A switch without a hardware model has only the ports its cables make, and the network file accepts most settings only for a port that exists:
// left in place they would stop the cable being deleted, or the saved configuration booting. A real switch keeps them while a cable is out, so
// they are put aside under the node's `unplugged` and come back when the same port is cabled again.
import {MODELS} from "./models.js";

// The network file's own check, handed over by spec.js: importing it here would make a circle through management.js.
let problemCount = () => 0;
export const checkWith = count => { problemCount = count; };
const clone = x => JSON.parse(JSON.stringify(x));
const isObj = x => x !== null && typeof x === "object" && !Array.isArray(x);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const emptied = o => o && !Object.keys(o).length;
const PORT_MAPS = ["descriptions", "portOptions", "stormControl", "portSecurity", "lldpPorts", "bandwidth", "arpTimeout"], GUARDS = ["bpduGuard", "rootGuard", "loopGuard"];
/** What a routed port (`no switchport`) takes with it: its addresses, and whatever routing and filtering names it. */
const ROUTED = ["ifaces", "secondary", "ifaces6", "linkLocal6", "ipv6Enable", "slaac", "ra", "dhcp6", "acl", "acl6", "nat", "ospf", "ospfInterfaces", "ospf6", "eigrp", "rip", "ripng", "hsrp", "vrrp",
  "pendingOspf", "pendingOspf6", "pendingHsrp", "pendingVrrp", "services", "routes6", "routes", "gw"];
const ADDRESSED = ["ifaces", "ifaces6", "linkLocal6"];
/** Where a port is named: as the key of these objects, as an entry of these lists, or as the interface of an entry. Anything else with the
 *  same text (an access list, a pool, a host name) is left alone. */
const PORT_KEYED = new Set([...ADDRESSED, "secondary", "ra", "dhcp6", "ospfInterfaces", "interfaces", "bind", "helpers"]);
const PORT_LISTS = new Set(["ipv6Enable", "slaac", "passive", "networks", "inside", "outside", "clients"]);
const NOT_A_PORT = /^(vlan|port-channel|tunnel|loopback)\d/i;

const bare = n => n?.kind === "switch" && !MODELS[n.model];
const split = ref => { const at = ref.indexOf(":"); return [ref.slice(0, at), ref.slice(at + 1)]; };
const cabled = (s, ref) => s.links.some(l => l.slice(0, 2).includes(ref));

function scrubbed(value, key, port) {
  const names = x => isObj(x) && (x.iface === port || x.interface === port || x.network === port);
  if (Array.isArray(value)) return value
    .filter(v => !(names(v) || (PORT_LISTS.has(key) && v === port) || ((key === "routes" || key === "routes6") && Array.isArray(v) && v.includes(port))))
    .map(v => scrubbed(v, null, port));
  if (!isObj(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([k, v]) => !(PORT_KEYED.has(key) && k === port) && !names(v)).map(([k, v]) => [k, scrubbed(v, k, port)]));
}
/** The parts of `before` that are not in `after`. */
function removed(before, after) {
  if (after === undefined) return before;
  let out;
  if (Array.isArray(before)) out = before.filter(x => !after.some(y => same(x, y)));
  else if (isObj(before)) out = Object.fromEntries(Object.entries(before).map(([k, v]) => [k, removed(v, after[k])]).filter(([, v]) => v !== undefined));
  return out && !emptied(out) ? out : undefined;
}
/** `now` with the parts put back; what has been set since stays. */
function merged(now, back) {
  if (now === undefined) return back;
  if (Array.isArray(now) && Array.isArray(back)) return [...now, ...back.filter(x => !now.some(y => same(x, y)))];
  if (isObj(now) && isObj(back)) return {...now, ...Object.fromEntries(Object.entries(back).map(([k, v]) => [k, merged(now[k], v)]))};
  return now;
}

const isRouted = (n, port) => ADDRESSED.some(k => n[k] && Object.hasOwn(n[k], port)) || n.ipv6Enable?.includes(port) || n.slaac?.includes(port);
function takeRoutedPort(n, port) {
  const before = clone(n);
  for (const k of ROUTED) if (n[k] !== undefined) {
    const next = scrubbed(n[k], k, port);
    if (same(next, n[k])) continue;
    n[k] = next;
    if (emptied(next) || next.networks?.length === 0) delete n[k];   // a routing process needs a network
  }
  // routes and a gateway need an interface to be on
  if (!ADDRESSED.some(k => Object.keys(n[k] || {}).length)) for (const k of ["routes", "gw", "services"]) delete n[k];
  return Object.fromEntries(ROUTED.map(k => [k, before[k] === undefined ? undefined : removed(before[k], n[k])]).filter(([, v]) => v !== undefined));
}

/** The ports `refs` ("SW1:p2") that have no cable any more give up their settings. Changes `s`. */
export function putAside(s, refs) {
  for (const ref of refs) {
    const [name, port] = split(ref), n = s.nodes.find(x => x.name === name);
    if (!bare(n) || cabled(s, ref)) continue;
    const kept = {};
    if (isRouted(n, port)) { const routed = takeRoutedPort(n, port); if (!emptied(routed)) kept.routed = routed; }
    for (const [owner, key, as = key] of [...PORT_MAPS.map(k => [n, k]), ...GUARDS.map(k => [n.stp, k]), [n.dot1x, "ports", "dot1x"]]) {
      if (owner?.[key]?.[port] === undefined) continue;
      kept[as] = owner[key][port];
      delete owner[key][port];
      if (emptied(owner[key])) delete owner[key];
    }
    if (n.media?.[port] !== undefined) {   // (the next cable says what the port is)
      delete n.media[port];
      if (emptied(n.media)) delete n.media;
    }
    const snooping = n.dhcpSnooping, arp = snooping?.arpInspection;
    for (const [owner, key, as = key] of [[snooping, "trusted"], [snooping, "ipSourceGuard"], [arp, "trusted", "arpTrusted"]]) if (owner?.[key]?.includes(port)) {
      kept[as] = true;
      owner[key] = owner[key].filter(x => x !== port);
    }
    for (const [owner, key, as] of [[snooping, "rateLimit", "rateLimit"], [arp, "limit", "arpLimit"]]) if (owner?.[key]?.[port] !== undefined) { kept[as] = owner[key][port]; delete owner[key][port]; }
    const fixed = (n.staticMacs || []).filter(e => e.port === port);
    if (fixed.length) { kept.staticMacs = fixed; n.staticMacs = n.staticMacs.filter(e => e.port !== port); if (!n.staticMacs.length) delete n.staticMacs; }
    for (const [group, channel] of Object.entries(n.channels || {})) if (channel.ports.includes(port)) { kept.channel = group; channel.ports = channel.ports.filter(x => x !== port); }   // the port-channel itself stays
    for (const [id, session] of Object.entries(n.monitor || {})) {
      if (session.sources[port]) { (kept.mirrorSources ||= {})[id] = session.sources[port]; delete session.sources[port]; }
      if (session.destination === port) { kept.mirrorDestination = id; delete session.destination; }
      if (session.destination === undefined && emptied(session.sources)) delete n.monitor[id];
    }
    if (emptied(n.monitor)) delete n.monitor;
    if (!emptied(kept)) n.unplugged = {...n.unplugged, [port]: kept};
  }
}

/** Put back what was set on a port that has its cable again. A setting the switch can no longer take (another port mirrors there now,
 *  say) is left out: it must not stop the cable. Returns the spec to use. */
export function plugBack(s, ref) {
  const [name, port] = split(ref), node = x => x.nodes.find(n => n.name === name);
  const {[port]: kept, ...others} = node(s).unplugged || {};
  if (!kept) return s;
  if (emptied(others)) delete node(s).unplugged; else node(s).unplugged = others;
  const session = (n, id) => ((n.monitor ||= {})[id] ||= {sources: {}});
  const list = (owner, key) => { if (owner) owner[key] = [...(owner[key] || []), port]; };
  const put = (owner, key, value) => { if (owner) (owner[key] ||= {})[port] = value; };
  const steps = Object.entries(kept).flatMap(([what, value]) =>
    what === "routed" ? ROUTED.filter(k => value[k] !== undefined).map(k => n => { n[k] = merged(n[k], value[k]); })
      : PORT_MAPS.includes(what) ? [n => put(n, what, value)]
      : GUARDS.includes(what) ? [n => put(n.stp, what, value)]
      : what === "mirrorSources" ? Object.entries(value).map(([id, direction]) => n => { session(n, id).sources[port] = direction; })
      : [{dot1x: n => put(n.dot1x, "ports", value),
          trusted: n => list(n.dhcpSnooping, "trusted"),
          ipSourceGuard: n => list(n.dhcpSnooping, "ipSourceGuard"),
          arpTrusted: n => list(n.dhcpSnooping?.arpInspection, "trusted"),
          rateLimit: n => put(n.dhcpSnooping, "rateLimit", value),
          arpLimit: n => put(n.dhcpSnooping?.arpInspection, "limit", value),
          staticMacs: n => { n.staticMacs = [...(n.staticMacs || []), ...value]; },
          channel: n => list(n.channels?.[value], "ports"),
          mirrorDestination: n => { const m = session(n, value); m.destination ??= port; }}[what]].filter(Boolean));
  let out = s, problems = problemCount(out);
  for (const step of steps) {
    const next = clone(out);
    step(node(next));
    const now = problemCount(next);
    if (now <= problems) { out = next; problems = now; }
  }
  return out;
}

/** A saved configuration is read against the cables there are now: settings for a port without one are put aside, and those put aside for a
 *  port that has its cable come back. Returns the spec to use. */
export function fitCables(spec, name) {
  const n = spec.nodes.find(x => x.name === name);
  if (!bare(n)) return spec;
  const ports = new Set([
    ...[...ADDRESSED, ...PORT_MAPS, "media"].flatMap(k => Object.keys(n[k] || {})), ...GUARDS.flatMap(k => Object.keys(n.stp?.[k] || {})),
    ...Object.keys(n.dot1x?.ports || {}), ...(n.ipv6Enable || []), ...(n.slaac || []),
    ...[n.dhcpSnooping, n.dhcpSnooping?.arpInspection].flatMap(o => [...(o?.trusted || []), ...(o?.ipSourceGuard || []), ...Object.keys(o?.rateLimit || o?.limit || {})]),
    ...(n.staticMacs || []).map(e => e.port), ...Object.values(n.channels || {}).flatMap(c => c.ports),
    ...Object.values(n.monitor || {}).flatMap(m => [...Object.keys(m.sources || {}), ...(m.destination === undefined ? [] : [m.destination])]),
  ]);
  let out = clone(spec);
  putAside(out, [...ports].filter(p => !NOT_A_PORT.test(p) && !Object.hasOwn(n.channels || {}, p)).map(p => `${name}:${p}`));
  for (const port of Object.keys(out.nodes.find(x => x.name === name).unplugged || {})) if (cabled(out, `${name}:${port}`)) out = plugBack(out, `${name}:${port}`);
  return out;
}
