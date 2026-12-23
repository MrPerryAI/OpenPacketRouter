// Where the network's core meets the monitoring features, so that network.js needs only a line at each place.
import {SNMP_PORT, TRAP_PORT, snmpAgent} from "./snmp.js";
import {startMonitor, trapReceiver} from "./monitor.js";
import {flowCollector} from "./netflow.js";
import {startTraffic, streamProblem, DISCARD_PORT, MAX_STREAMS} from "./traffic.js";

export {countSent, countReceived, forgetCounters} from "./counters.js";
export {linkTraps, configTraps} from "./snmp.js";
export {flowSee, flowCache} from "./netflow.js";
export {portStats, markCounters} from "./counters.js";
export {lastTrap, trapText} from "./monitor.js";
export {streamProblem} from "./traffic.js";

/** The handler for a UDP port one of these services owns on `node`, or undefined. */
export function netmgmtService(node, port) {
  if (port === SNMP_PORT && node.management?.snmp?.communities?.length) return snmpAgent(node);
  if (port === TRAP_PORT && node.services.monitor) return trapReceiver(node);
  if (node.services.netflow && port === node.services.netflow) return flowCollector(node);
  return undefined;
}
/** Generated traffic arrives and is thrown away (a discard service needs no setting here, so nothing is answered). */
export const discarded = p => p.udp.dport === DISCARD_PORT && p.udp.payload?.traffic === true;
export function startNetmgmtApps(node) {
  if (node.services.monitor) startMonitor(node);
  if (node.services.traffic) startTraffic(node);
}

const object = v => v !== null && typeof v === "object" && !Array.isArray(v);
const ip = v => typeof v === "string" && /^(\d{1,3}\.){3}\d{1,3}$/.test(v) && v.split(".").every(x => +x <= 255);
/** Problems with services.monitor, services.netflow and services.traffic of a spec node: [[key, message]]. */
export function netmgmtProblems(n) {
  const out = [], sv = n.services || {}, end = n.kind === "host" || n.kind === "server";
  for (const key of ["monitor", "netflow", "traffic"]) if (sv[key] !== undefined && !end) out.push([key, `${key} runs on a PC or server`]);
  const m = sv.monitor;
  if (m !== undefined && !(object(m) && (m.interval === undefined || (Number.isInteger(m.interval) && m.interval >= 5 && m.interval <= 3600)) &&
      Array.isArray(m.devices) && m.devices.length <= 16 && m.devices.every(d => object(d) && ip(d.address) && typeof d.community === "string" && /^[!-~]{1,32}$/.test(d.community))))
    out.push(["monitor", "monitor takes {interval: 5 to 3600 seconds, devices: [{address, community}]} with at most 16 devices"]);
  if (sv.netflow !== undefined && !(Number.isInteger(sv.netflow) && sv.netflow >= 1024 && sv.netflow <= 65535)) out.push(["netflow", "netflow is the UDP port the collector listens on, 1024 to 65535"]);
  const t = sv.traffic;
  if (t !== undefined) {
    if (!Array.isArray(t) || t.length > MAX_STREAMS || new Set(t.map(x => x?.to)).size !== t.length || t.some(x => !object(x) || !ip(x.to)))
      out.push(["traffic", `traffic is a list of at most ${MAX_STREAMS} entries {to, rate, size}, one for each destination address`]);
    else for (const x of t) { const problem = streamProblem(x); if (problem) out.push(["traffic", problem]); }
  }
  return out;
}
/** management.flow of a router. */
export const flowSettingsOk = v => object(v) && Object.keys(v).every(k => ["destination", "port", "version", "interfaces"].includes(k)) &&
  (v.destination === undefined || ip(v.destination)) && (v.destination === undefined) === (v.port === undefined) &&
  (v.port === undefined || (Number.isInteger(v.port) && v.port >= 1 && v.port <= 65535)) && (v.version === undefined || v.version === 9) &&
  (v.interfaces === undefined || (object(v.interfaces) && Object.values(v.interfaces).every(d => Array.isArray(d) && d.length && d.every(x => ["ingress", "egress"].includes(x)))));
