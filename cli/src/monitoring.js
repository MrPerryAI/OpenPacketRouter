// SNMP, NetFlow, the monitoring server, steady traffic and interface counters: the model edits, the lines of the running configuration,
// the show commands and snmpget / snmpwalk. SNMP and NetFlow settings of a router or switch live in the management section of the model;
// what a PC or server runs (monitor, collector, traffic) is one of its services.
import {netmgmt, snmp as snmpMod} from "./engine-modules.js";
import * as M from "./model.js";

const KEY = "openpacketrouter:management";
const need = (ok, message) => { if (!ok) throw new Error(message); };
const ensure = model => (model[KEY] ||= {});
const config = model => model[KEY] || {};
const kbit = rate => `${rate / 1000}kbit`;
const bits = word => { const m = /^([\d.]+)(bit|kbit|mbit|gbit)$/.exec(word); return Math.round(+m[1] * {bit: 1, kbit: 1e3, mbit: 1e6, gbit: 1e9}[m[2]]); };

function tidy(model, key) {
  const value = config(model)[key];
  if (!value) return;
  for (const [k, v] of Object.entries(value)) if (typeof v === "object" && !Object.keys(v).length) delete value[k];
  if (!Object.keys(value).length) delete model[KEY][key];
}
const snmpOf = model => ensure(model).snmp ||= {};

export const MONITORING_HANDLERS = {
  "snmp.community": ({model}, [name, acl], access) => {
    const list = snmpOf(model).communities ||= [], entry = {name, access, ...(acl !== undefined ? {acl: String(acl)} : {})};
    const at = list.findIndex(c => c.name === name);
    if (at < 0) { need(list.length < 8, "At most eight communities."); list.push(entry); } else list[at] = entry;
  },
  "snmp.no-community": ({model}, [name]) => {
    const s = config(model).snmp;
    need(s?.communities?.some(c => c.name === name), `There is no community ${name}.`);
    s.communities = s.communities.filter(c => c.name !== name); tidy(model, "snmp");
  },
  "snmp.text": ({model}, [value], key) => { snmpOf(model)[key] = value.trim(); },
  "snmp.no-text": ({model}, _, key) => { if (config(model).snmp) { delete config(model).snmp[key]; tidy(model, "snmp"); } },
  "snmp.host": ({model}, [address, community]) => {
    const list = snmpOf(model).hosts ||= [], at = list.findIndex(h => h.address === address);
    if (at < 0) { need(list.length < 4, "At most four trap receivers."); list.push({address, community}); } else list[at] = {address, community};
  },
  "snmp.no-host": ({model}, [address, community]) => {
    const s = config(model).snmp;
    if (community) need(s?.hosts?.some(h => h.address === address && h.community === community), "That receiver and community are not configured together.");
    need(s?.hosts?.some(h => h.address === address), `${address} is not a trap receiver of this device.`);
    s.hosts = s.hosts.filter(h => h.address !== address); tidy(model, "snmp");
  },
  "snmp.traps": ({model}, _, kind) => {
    const s = snmpOf(model), set = new Set(s.traps || []);
    for (const k of kind === "all" ? ["link", "config"] : [kind]) set.add(k);
    s.traps = ["link", "config"].filter(k => set.has(k));
  },
  "snmp.no-traps": ({model}, _, kind) => {
    const s = config(model).snmp; if (!s?.traps) return;
    s.traps = s.traps.filter(k => kind !== "all" && k !== kind); tidy(model, "snmp");
  },
  "snmp.version3": () => ({out: "% SNMP version 3 (users and groups) is not simulated. Use a version 2c community, and limit who may use it with an access list."}),

  "flow.destination": ({model}, [address, port]) => { Object.assign(ensure(model).flow ||= {}, {destination: address, port}); },
  "flow.no-destination": ({model}) => { const f = config(model).flow; if (f) { delete f.destination; delete f.port; tidy(model, "flow"); } },
  "flow.version": ({model}) => { (ensure(model).flow ||= {}).version = 9; },
  "flow.no-version": ({model}) => { if (config(model).flow) { delete config(model).flow.version; tidy(model, "flow"); } },
  "flow.interface": ({model, s}, _, direction) => {
    M.iface(model, s.iface);
    const list = (ensure(model).flow ||= {}).interfaces ||= {}, set = new Set([...(list[s.iface] || []), direction]);
    list[s.iface] = ["ingress", "egress"].filter(d => set.has(d));
  },
  "flow.no-interface": ({model, s}, _, direction) => {
    const list = config(model).flow?.interfaces;
    if (!list?.[s.iface]) return;
    list[s.iface] = list[s.iface].filter(d => d !== direction);
    if (!list[s.iface].length) delete list[s.iface];
    tidy(model, "flow");
  },

  "monitoring.device": ({model}, [address, community]) => {
    const m = M.services(model).monitor ||= {devices: []}, at = m.devices.findIndex(d => d.address === address);
    if (at < 0) m.devices.push({address, community}); else m.devices[at] = {address, community};
  },
  "monitoring.no-device": ({model}, [address]) => {
    const s = M.services(model), m = s.monitor;
    need(m?.devices.some(d => d.address === address), `${address} is not being monitored.`);
    m.devices = m.devices.filter(d => d.address !== address);
    if (!m.devices.length && m.interval === undefined) delete s.monitor;
  },
  "monitoring.interval": ({model}, [seconds]) => { (M.services(model).monitor ||= {devices: []}).interval = seconds; },
  "monitoring.off": ({model}) => { delete M.services(model).monitor; },
  "monitoring.collector": ({model}, [port]) => { M.services(model).netflow = port ?? 2055; },
  "monitoring.no-collector": ({model}) => { delete M.services(model).netflow; },

  "traffic.start": ({model}, [address, rate, size]) => {
    const s = M.services(model), list = (s.traffic || []).filter(t => t.to !== address);
    const entry = {to: address, rate: bits(rate), ...(size !== undefined ? {size} : {})}, problem = netmgmt.streamProblem(entry);
    need(!problem, `${problem}.`);
    need(list.length < 4, "At most four traffic streams on one computer.");
    s.traffic = [...list, entry];
  },
  "traffic.stop": ({model}, [address]) => {
    const s = M.services(model);
    need(s.traffic?.length && (address === undefined || s.traffic.some(t => t.to === address)), "No traffic is being sent there.");
    s.traffic = address === undefined ? [] : s.traffic.filter(t => t.to !== address);
    if (!s.traffic.length) delete s.traffic;
  },
};

/** The global lines (printed with the management settings). */
export function monitoringLines(m) {
  const out = [], s = m.snmp, f = m.flow;
  for (const c of s?.communities || []) out.push(`snmp-server community ${c.name} ${c.access}${c.acl ? ` ${c.acl}` : ""}`);
  if (s?.location) out.push(`snmp-server location ${s.location}`);
  if (s?.contact) out.push(`snmp-server contact ${s.contact}`);
  for (const h of s?.hosts || []) out.push(`snmp-server host ${h.address} version 2c ${h.community}`);
  for (const k of s?.traps || []) out.push(`snmp-server enable traps ${k === "link" ? "snmp" : "config"}`);
  if (f?.version) out.push(`ip flow-export version ${f.version}`);
  if (f?.destination) out.push(`ip flow-export destination ${f.destination} ${f.port}`);
  return out;
}
export const flowInterfaceLines = (model, name) => (config(model).flow?.interfaces?.[name] || []).map(d => ` ip flow ${d}`);
export function monitoringServiceLines(s) {
  const out = [];
  if (s.netflow) out.push(`netflow collector ${s.netflow}`);
  if (s.monitor?.interval !== undefined) out.push(`monitor interval ${s.monitor.interval}`);
  for (const d of s.monitor?.devices || []) out.push(`monitor device ${d.address} community ${d.community}`);
  for (const t of s.traffic || []) out.push(`traffic ${t.to} rate ${kbit(t.rate)}${t.size !== undefined ? ` size ${t.size}` : ""}`);
  if (out.length) out.push("!");
  return out;
}

/** The traffic numbers of one port for `show interfaces`: null without a running network or for a port that carries no frames of its own. */
export function portCounters(backend, device, port) {
  let net; try { net = backend.network?.(); } catch { return null; }
  const node = net?.nodes.get(device), owner = node && (node.bridge || node), i = owner?.ifaces[port];
  if (!i || i.parent || i.svi || i.channel || !i.link) return null;
  return netmgmt.portStats(net, device, port, {sinceClear: true});
}
export const counterLines = (c, halfDuplex) => c ? [
  `  30 second input rate ${c.inRate} bits/sec, ${c.inPps} packets/sec`,
  `  30 second output rate ${c.outRate} bits/sec, ${c.outPps} packets/sec`,
  `  ${c.inPackets} packets input, ${c.inOctets} bytes, ${c.inDrops} input drops`,
  `  ${c.inErrors} input errors, ${c.crc} CRC, ${c.runts} runts, ${c.giants} giants`,
  `  ${c.outPackets} packets output, ${c.outOctets} bytes, ${c.outDrops} output drops`,
  // only a half duplex cable can have them
  ...(halfDuplex || c.collisions || c.lateCollisions ? [`  ${c.collisions} collisions, ${c.lateCollisions} late collision${c.lateCollisions === 1 ? "" : "s"}`] : []),
] : [];

export const rateText = n => n >= 1e6 ? `${(n / 1e6).toFixed(2)} Mbit/s` : n >= 1000 ? `${(n / 1000).toFixed(1)} kbit/s` : `${n} bit/s`;
const protocol = n => ({1: "ICMP", 6: "TCP", 17: "UDP", 50: "ESP", 89: "OSPF"})[n] ?? String(n);
const stack = ctx => { const n = ctx.backend.network?.()?.nodes.get(ctx.device); return n && (n.l3 || n); };

export const MONITORING_SHOWS = {
  "show.snmp": ctx => {
    const s = config(ctx.model).snmp;
    if (!s?.communities?.length && !s?.hosts?.length) return {json: {}, text: "SNMP is not configured (snmp-server community NAME ro starts it)"};
    const json = {location: s.location ?? null, contact: s.contact ?? null, communities: s.communities || [], hosts: s.hosts || [], traps: s.traps || []};
    return {json, text: [`Location: ${json.location ?? "not set"}`, `Contact: ${json.contact ?? "not set"}`,
      ...json.communities.map(c => `Community ${c.name}: ${c.access === "rw" ? "read and write" : "read only"}${c.acl ? `, access list ${c.acl}` : ""}`),
      ...json.hosts.map(h => `Trap receiver ${h.address}, version 2c, community ${h.community}`),
      `Traps: ${json.traps.length ? json.traps.map(k => k === "link" ? "link up and down" : "configuration changes").join(", ") : "none enabled"}`,
      "Version 2c sends the community name as plain text."].join("\n")};
  },
  "show.flow-export": ctx => {
    const flow = config(ctx.model).flow;
    if (!flow?.destination) return {json: {}, text: "No NetFlow collector configured"};
    const json = {version: 9, destination: flow.destination, port: flow.port ?? 2055, datagrams: stack(ctx)?.flowSequence ?? 0};
    return {json, text: `NetFlow version ${json.version} to ${json.destination} on UDP port ${json.port}\n${json.datagrams} datagrams prepared for export`};
  },
  "show.flow-cache": ctx => {
    const node = stack(ctx), flows = node ? netmgmt.flowCache(node) : [];
    if (!config(ctx.model).flow?.interfaces) return {json: [], text: "No interface counts flows (interface, then ip flow ingress)"};
    return {json: flows, text: flows.length ? ctx.table(["Source", "Destination", "Protocol", "Src port", "Dst port", "In", "Out", "Packets", "Bytes"],
      flows.map(f => [f.src, f.dst, protocol(f.protocol), f.sport, f.dport, f.inIf, f.outIf, f.packets, f.bytes])) : "The flow cache is empty: no counted traffic in the last few seconds"};
  },
  "show.monitoring": ctx => {
    const node = stack(ctx), cfg = M.services(ctx.model).monitor;
    if (!cfg) return {json: {}, text: "This computer monitors nothing (monitor device ADDRESS community NAME)"};
    const data = node?.monitorData || {devices: {}, traps: []};
    const devices = cfg.devices.map(d => {
      const s = data.devices[d.address] || {}, trap = node ? netmgmt.lastTrap(node, d.address) : null;
      const silent = s.reachable === false;   // what it said before is history, not how it stands now
      return {address: d.address, name: s.sysName ?? null, reachable: s.reachable ?? null, lastAnswerAt: s.lastAnswer === null || s.lastAnswer === undefined ? null : Math.round(s.lastAnswer), lastTrap: trap ? netmgmt.trapText(trap) : null,
        earlier: data.traps.filter(t => t !== trap && (t.from === d.address || s.sysName && t.sysName === s.sysName))
          .slice(-4).reverse().map(t => `${netmgmt.trapText(t)}, at ${Math.round(t.t)} s`),
        lastTrapAt: trap ? Math.round(trap.t) : null,
        interfaces: Object.values(s.interfaces || {}).map(i => { const last = i.samples.at(-1) || {};
          return silent ? {name: i.name, status: "unknown", inRate: null, outRate: null, errors: null, drops: null}
            : {name: i.name, status: i.oper, inRate: last.in ?? 0, outRate: last.out ?? 0, errors: i.errors ?? 0, drops: i.drops ?? 0}; })};
    });
    const text = devices.map(d => [
      `${d.name ?? d.address} (${d.address}): ${d.reachable === null ? "not polled yet" : d.reachable ? "answering" : d.lastAnswerAt === null ? "no answer" : `no answer since ${d.lastAnswerAt} s`}`,
      ...(d.lastTrap ? [`  Last trap: ${d.lastTrap}, at ${d.lastTrapAt} s`] : ["  No trap received"]),
      ...d.earlier.map(t => `  Earlier trap: ${t}`),
      ...(d.interfaces.length ? [ctx.table(["Interface", "Status", "In", "Out", "Input errors", "Output drops"],
        d.interfaces.map(i => [i.name, i.status, ...(i.inRate === null ? ["-", "-", "-", "-"] : [rateText(i.inRate), rateText(i.outRate), i.errors, i.drops])]))] : [])].join("\n")).join("\n\n");
    return {json: devices, text: `Polling every ${cfg.interval ?? 10} seconds\n\n${text || "No devices added yet"}`};
  },
  "show.netflow": ctx => {
    const node = stack(ctx);
    if (!M.services(ctx.model).netflow) return {json: [], text: "This computer collects no flow records (netflow collector)"};
    const top = node?.flowData?.top || [];
    return {json: top, text: top.length ? "Top talkers\n" + ctx.table(["Source", "Destination", "Protocol", "Dst port", "Packets", "Bytes", "Reported by"],
      top.map(t => [t.src, t.dst, protocol(t.proto), t.dport, t.packets, t.bytes, t.exporter])) : "No flow records received yet"};
  },
  "show.traffic": ctx => {
    const node = stack(ctx), list = M.services(ctx.model).traffic || [];
    const rows = list.map(t => ({to: t.to, rate: t.rate, size: t.size ?? 1000, ...(node?.trafficSent?.[t.to] || {packets: 0, bytes: 0})}));
    return {json: rows, text: rows.length ? ctx.table(["To", "Rate", "Bytes each", "Packets sent"], rows.map(r => [r.to, rateText(r.rate), r.size, r.packets])) : "No traffic is being sent"};
  },
};

// ---------------------------------------------------------------- snmpget and snmpwalk
const STATUS = {1: "up", 2: "down"};
function valueText(b) {
  if (b.type === "timeticks") { const s = b.value / 100; return `${b.value} (${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")})`; }
  if (/^if(Admin|Oper)Status\./.test(b.name)) return `${STATUS[b.value] ?? "other"} (${b.value})`;
  return String(b.value ?? "");
}
export const monitoringTools = (backend, device) => ({
  "tools.snmp": ([community, dst, oid], how) => {
    const walk = how === "walk", next = how === "next";
    if (oid !== undefined && !snmpMod.toOid(oid)) return {out: `% ${oid} is not a name this simulator knows. Try sysName, sysUpTime, ifDescr, ifOperStatus, ifInOctets, ifOutOctets or ifInErrors.`};
    let r; try { r = backend.run ? backend.run(device(), {do: "snmp", dst, community, oid: oid ?? "system", walk, ...(next ? {next} : {})}) : null; } catch (e) { return {out: `% ${e.message}`}; }
    if (!r) return {out: "% snmpget is not available in this session."};
    if (next && r.ok && !r.bindings.length) return {out: `There are no more objects after ${oid}`, changed: "actions", json: r};
    return {out: r.ok ? [...r.bindings.map(b => `${b.name} = ${valueText(b)}`), ...(r.stopped ? [r.stopped] : [])].join("\n") : `% ${r.error}`, changed: "actions", json: r};
  },
});
