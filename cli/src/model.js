import {addr6} from "./engine-modules.js";
// The configuration model: the contract between commands and backends (docs/cli-design.md).
//
// It follows OpenConfig's tree and leaf names (system, interfaces, network-instances, stp, relay-agent). Keyed
// lists are stored as objects keyed by the list key, which makes them easy to edit; toOpenConfig() converts them
// to the standard JSON encoding (lists of entries) for export. Things OpenConfig has no model for live under
// "openpacketrouter:" keys.

export const clone = o => JSON.parse(JSON.stringify(o));
const own = (o, k, init) => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : (o[k] = init));

export function emptyModel(hostname) {
  return {
    system: {config: {hostname}},
    interfaces: {interface: {}},
    "network-instances": {"network-instance": {default: {
      config: {name: "default"},
      protocols: {protocol: {STATIC: {"static-routes": {static: {}}}}},
      vlans: {vlan: {}},
    }}},
    stp: {global: {config: {}}, interfaces: {interface: {}}},
    "relay-agent": {dhcp: {interfaces: {interface: {}}}},
    "openpacketrouter:services": {},
  };
}

// ---- accessors (create on the way down when `make`)

export const hostname = m => m.system.config.hostname;
export const interfaces = m => m.interfaces.interface;
export function iface(m, name, make = true) {
  const all = interfaces(m);
  if (!all[name]) { if (!make) return null; all[name] = {config: {name, enabled: true}}; }
  return all[name];
}
/** The IPv4 container of an interface's untagged subinterface (index 0), as in openconfig-if-ip. */
export function ipv4(ifc, make = true) {
  if (!make && !ifc.subinterfaces?.subinterface?.["0"]?.ipv4) return null;
  const sub = own(own(own(ifc, "subinterfaces", {}), "subinterface", {}), "0", {config: {index: 0}});
  return own(sub, "ipv4", {addresses: {address: {}}, config: {"dhcp-client": false}});
}
/** The IPv6 container of an interface's untagged subinterface (openconfig-if-ip). */
export function ipv6(ifc, make = true) {
  if (!make && !ifc.subinterfaces?.subinterface?.["0"]?.ipv6) return null;
  const sub = own(own(own(ifc, "subinterfaces", {}), "subinterface", {}), "0", {config: {index: 0}});
  return own(sub, "ipv6", {addresses: {address: {}}});
}
/** Autoconfiguration (hosts) and router advertisement settings (routers) of an interface. */
export const autoconfig6 = ifc => !!ipv6(ifc, false)?.config?.autoconfig;
export const raOf = ifc => ipv6(ifc, false)?.["router-advertisement"]?.config || null;
export const addressesOf6 = ifc => Object.values(ipv6(ifc, false)?.addresses.address || {}).map(a => ({ip: a.config.ip, prefixLength: a.config["prefix-length"]}));
/** The link-local address set by hand, if any. */
export const linkLocal6 = ifc => ifc ? ipv6(ifc, false)?.config?.["openpacketrouter:link-local"] : undefined;
/** `ipv6 enable` on the interface. */
export const ipv6Enabled = ifc => !!(ifc && ipv6(ifc, false)?.config?.["openpacketrouter:enable"]);
/** Does the interface have IPv6 with a link-local address of its own (typed, or from `ipv6 enable`)? */
export const hasLinkLocal6 = ifc => !!linkLocal6(ifc) || ipv6Enabled(ifc);
/** [{ip, prefixLength}] of an interface. */
export const addressesOf = ifc => Object.values(ipv4(ifc, false)?.addresses.address || {}).map(a => ({ip: a.config.ip, prefixLength: a.config["prefix-length"]}));
/** Further addresses (`ip address A M secondary`), [{ip, prefixLength}]. They are in use only beside a first address. */
export const SECONDARY = "openpacketrouter:secondary";
export const secondariesOf = ifc => ifc?.[SECONDARY] || [];
/** Every address in use on an interface, the first one first. */
export const allAddressesOf = ifc => addressesOf(ifc).length ? [...addressesOf(ifc), ...secondariesOf(ifc)] : [];
export const dhcpClientOf = ifc => !!ipv4(ifc, false)?.config["dhcp-client"];
export const switchedVlan = (ifc, make = true) => make ? own(own(own(ifc, "ethernet", {}), "switched-vlan", {}), "config", {}) : ifc.ethernet?.["switched-vlan"]?.config || null;

const ni = m => m["network-instances"]["network-instance"].default;
/** Static routes: {prefix: {"next-hops": {"next-hop": {index: {config: {"next-hop": ip}}}}}} in the order they were added. */
export const statics = m => ni(m).protocols.protocol.STATIC["static-routes"].static;
const isV6 = prefix => prefix.includes(":");   // IPv6 and IPv4 static routes share one table, told apart by the prefix
const staticRoutes = (m, v6) => Object.entries(statics(m)).filter(([prefix]) => isV6(prefix) === v6).flatMap(([prefix, r]) =>
  Object.values(r["next-hops"]["next-hop"]).map(h => ({prefix, nextHop: h.config["next-hop"], ...(h.config.label ? {label: h.config.label} : {}),
    ...(h.config.distance !== undefined ? {distance: h.config.distance} : {}), ...(h.config.interface !== undefined ? {interface: h.config.interface} : {})})));
export const staticList = m => staticRoutes(m, false);
export const staticList6 = m => staticRoutes(m, true);

export function addStatic6(m, prefix, hop, distance, out) {
  const route = statics(m)[prefix] ||= {prefix, config: {prefix}, "next-hops": {"next-hop": {}}};
  const index = out ? `${hop}%${out}` : hop;
  route["next-hops"]["next-hop"][index] = {index, config: {index, "next-hop": hop,
    ...(out ? {interface: out} : {}), ...(distance != null ? {distance} : {})}};
}
/** `ip ospf ...` typed on an interface while there is no `router ospf` waits here: {name: the same entry as under the process}. */
const WAITING = "openpacketrouter:ospf-interfaces";
const ospfEntry = name => ({config: {id: name}, timers: {config: {}}});
/** OSPFv2 (openconfig-ospfv2): null until `router ospf`. Its networks are under "openpacketrouter:networks" (OpenConfig selects interfaces per area instead). */
export const ospf = (m, make = false) => {
  const all = ni(m).protocols.protocol;
  if (!all.OSPF) {
    if (!make) return null;
    all.OSPF = {identifier: "OSPF", config: {identifier: "OSPF", name: "ospf"}, ospfv2: {global: {config: {}}, "openpacketrouter:networks": [], "openpacketrouter:redistribute": [], "openpacketrouter:ranges": [], areas: {area: {"0": {interfaces: {interface: m[WAITING] ?? {}}}}}}};
    delete m[WAITING];
  }
  return all.OSPF.ospfv2;
};
/** `no router ospf`: what was set on the interfaces stays with them; passive-interface belongs to the process and goes. */
export const ospfDelete = m => {
  for (const [name, e] of Object.entries(ospf(m)?.areas.area["0"].interfaces.interface ?? {})) {
    const {passive, ...config} = e.config;
    if (Object.keys(config).length > 1 || Object.keys(e.timers.config).length) (m[WAITING] ||= {})[name] = {config, timers: e.timers};
  }
  delete ni(m).protocols.protocol.OSPF;
};
/** One interface's OSPF settings: {config: {metric, priority, "network-type"}, timers: {config: {...}}}. */
export const ospfIf = (m, name, make = true) => {
  const all = ospf(m, make)?.areas.area["0"].interfaces.interface; if (!all) return null;
  if (!all[name]) { if (!make) return null; all[name] = ospfEntry(name); }
  return all[name];
};
/** Every interface's OSPF settings, with or without a process. */
export const ospfInterfaces = m => ospf(m)?.areas.area["0"].interfaces.interface ?? m[WAITING] ?? {};
/** ospfIf for the `ip ospf` commands, which do not start a process. */
export const ospfSettings = (m, name, make = true) => {
  if (ospf(m)) return ospfIf(m, name, make);
  if (make) ((m[WAITING] ||= {})[name] ||= ospfEntry(name));
  return m[WAITING]?.[name] ?? null;
};
export const forgetOspfInterface = (m, name) => {
  delete ospfInterfaces(m)[name];
  if (m[WAITING] && !Object.keys(m[WAITING]).length) delete m[WAITING];
};
export const vlans = m => ni(m).vlans.vlan;
/** Is the VLAN database explicit (engine spec key vlanDb)? Then a VLAN exists only if it is in vlans(m) (plus VLAN 1 and 1002-1005, which always exist), and a port in a missing VLAN is inactive. */
export const vlanDbExplicit = m => !!m["openpacketrouter:vlan-database"];
/** The mode a switch port has when nothing is configured on it: "dynamic-auto" on a hardware model's switch (engine/src/models.js switchportDefault), else null (a static access port). */
export const defaultPortMode = m => m["openpacketrouter:default-port-mode"] ?? null;
/** MAC table settings (openconfig-network-instance fdb): config["mac-aging-time"] in seconds; absent = the default (300). */
export const fdb = m => (ni(m).fdb ||= {config: {}}).config;

/** Port mirroring sessions (openconfig-mirror-like): {"1": {destination: "p3", sources: {p1: "rx"|"tx"|"both"}}}; absent = none. */
export const monitor = (m, make = true) => make ? (m.monitor ||= {}) : (m.monitor || {});

/** Link aggregation (openconfig-if-aggregate / openconfig-lacp): a member port has ethernet.config["aggregate-id"] = "Po1";
 *  the port-channel is an interface of its own (type ieee8023adLag); its LACP interval (FAST/SLOW) lives under lacp.interfaces. */
export const lagOf = ifc => ifc?.ethernet?.config?.["aggregate-id"];
export const setLag = (ifc, id) => { own(own(ifc, "ethernet", {}), "config", {})["aggregate-id"] = id; };
export const clearLag = ifc => { if (ifc?.ethernet?.config) delete ifc.ethernet.config["aggregate-id"]; };
export const isLagName = n => /^Po\d+$/.test(n);
/** The member ports and port-channels of every channel. */
export const lagPorts = m => new Set(Object.entries(interfaces(m)).flatMap(([p, i]) => isLagName(p) ? [p] : lagOf(i) ? [p, lagOf(i)] : []));
/** The member ports and port-channels of PAgP channels: Linux cannot make these, so its export leaves all of them out. */
export const pagpPorts = m => new Set(Object.entries(interfaces(m)).filter(([, i]) => ["desirable", "auto"].includes(i["openpacketrouter:channel-mode"]))
  .flatMap(([p, i]) => [p, lagOf(i)].filter(Boolean)));
/** What those exports do not make, and so must not name: the PAgP channels and members, and a port-channel with no member. */
export const unmadePorts = m => new Set([...pagpPorts(m),
  ...Object.keys(interfaces(m)).filter(n => isLagName(n) && !Object.values(interfaces(m)).some(i => lagOf(i) === n))]);
export const lacpInterval = (m, name, make = true) => {
  const all = ((m.lacp ||= {interfaces: {interface: {}}}).interfaces.interface);
  if (!all[name]) { if (!make) return null; all[name] = {name, config: {name}}; }
  return all[name].config;
};

export const stpGlobal = m => m.stp.global.config;
/** Per-VLAN spanning-tree settings (pvst, rapid-pvst): {"10": {"bridge-priority": 4096, cost: {port: n}, "port-priority": {port: n}}}. */
export const vlanSettings = (m, make = false) => m.stp["openpacketrouter:vlans"] || (make ? (m.stp["openpacketrouter:vlans"] = {}) : {});
export const stpEnabled = m => (stpGlobal(m)["enabled-protocol"] || []).length > 0;
export const stpPort = (m, p, make = true) => {
  const all = m.stp.interfaces.interface;
  if (!all[p]) { if (!make) return null; all[p] = {config: {name: p}}; }
  return all[p].config;
};
export const relayInterfaces = m => m["relay-agent"].dhcp.interfaces.interface;
export function relayHelpers(m, name, make = true) {
  const all = relayInterfaces(m);
  if (!all[name]) { if (!make) return []; all[name] = {config: {id: name, "helper-address": []}}; }
  return all[name].config["helper-address"];
}
export const services = m => m["openpacketrouter:services"];

// ---- export

const LIST_KEYS = {"interface": "name", "subinterface": "index", "address": "ip", "static": "prefix", "next-hop": "index",
  "protocol": "identifier", "area": "identifier", "network-instance": "name", "vlan": "vlan-id"};

/** The model in OpenConfig's standard JSON encoding: keyed objects become lists of entries with their key leaf. */
export function toOpenConfig(m) {
  const walk = (node, key) => {
    if (Array.isArray(node)) return node.map(x => walk(x));
    if (!node || typeof node !== "object") return node;
    if (key && LIST_KEYS[key] && !key.startsWith("openpacketrouter:")) {
      const k = LIST_KEYS[key];
      return Object.entries(node).map(([id, v]) => ({[k]: /^\d+$/.test(id) && k !== "ip" && k !== "prefix" ? +id : id, ...walk(v)}));
    }
    const out = {};
    for (const [k, v] of Object.entries(node)) out[k] = k.startsWith("openpacketrouter:") ? clone(v) : walk(v, k);
    return out;
  };
  const o = walk(m);
  return {
    "openconfig-system:system": o.system,
    "openconfig-interfaces:interfaces": o.interfaces,
    "openconfig-network-instance:network-instances": o["network-instances"],
    "openconfig-spanning-tree:stp": o.stp,
    "openconfig-relay-agent:relay-agent": o["relay-agent"],
    "openpacketrouter:services": o["openpacketrouter:services"],
    ...Object.fromEntries(Object.entries(o).filter(([key]) => ["openpacketrouter:management", "openpacketrouter:startup-config"].includes(key))),
  };
}

export function advertisement(model, port) {
  const i = iface(model, port, false);
  if (!i || i.config.enabled === false) return null;
  const a = addressesOf6(i)[0];
  return addr6.advertisement6(a && `${a.ip}/${a.prefixLength}`, model.ipv6UnicastRouting, raOf(i), hasLinkLocal6(i), (i["openpacketrouter:media"] ?? services(model).hardware?.media?.[port]) === "serial");
}
