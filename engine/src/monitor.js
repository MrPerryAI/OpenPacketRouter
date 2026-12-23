// A monitoring server (services.monitor = {interval, devices: [{address, community}]}): it polls each device over SNMP, keeps the last samples
// of every interface and records the traps it receives. Rates come from the difference between two polls, as a real monitoring tool works them out.
import {snmpRequest, decodeTrap, OID} from "./snmp.js";

export const DEFAULT_INTERVAL = 10, KEEP_SAMPLES = 60, KEEP_TRAPS = 50;
const COLUMNS = ["ifDescr", "ifSpeed", "ifAdminStatus", "ifOperStatus", "ifInOctets", "ifInErrors", "ifOutOctets", "ifOutDiscards"];

const dataOf = node => node.monitorData ||= {devices: {}, traps: []};

/** Ask one device for everything, a few table rows at a time. */
function poll(node, device) {
  const net = node.net, state = dataOf(node).devices[device.address] ||= {sysName: null, reachable: null, lastAnswer: null, interfaces: {}};
  if (state.busy) return;
  state.busy = true;
  const silent = () => { state.busy = false; state.reachable = false; };
  const ask = (message, then) => snmpRequest(node, device.address, {community: device.community, ...message}, r => r ? then(r.bindings) : silent());
  const rows = {};
  const walk = at => ask({pdu: "get-bulk-request", maxRepetitions: 3, bindings: at.map(oid => ({oid}))}, bindings => {
    const next = [...at];
    let more = bindings.length > 0;
    bindings.forEach((b, i) => {
      const column = i % COLUMNS.length, base = OID[COLUMNS[column]] + ".";
      if (b.oid.startsWith(base)) { (rows[b.oid.slice(base.length)] ||= {})[COLUMNS[column]] = b.value; next[column] = b.oid; }
      else if (column === 0) more = false;
    });
    if (more && Object.keys(rows).length < 100) walk(next); else finish();
  });
  const finish = () => {
    const t = net.time;
    Object.assign(state, {busy: false, reachable: true, lastAnswer: t});
    for (const [index, row] of Object.entries(rows)) {
      const i = state.interfaces[index] ||= {samples: []}, was = i.last;
      const dt = was ? t - was.t : 0, rate = key => dt > 0 && row[key] >= was[key] ? Math.round((row[key] - was[key]) * 8 / dt) : 0;
      Object.assign(i, {name: row.ifDescr, speed: row.ifSpeed, admin: row.ifAdminStatus === 1 ? "up" : "down", oper: row.ifOperStatus === 1 ? "up" : "down",
        errors: row.ifInErrors, drops: row.ifOutDiscards, last: {t, ifInOctets: row.ifInOctets, ifOutOctets: row.ifOutOctets}});
      i.samples.push({t, in: was ? rate("ifInOctets") : 0, out: was ? rate("ifOutOctets") : 0, errors: row.ifInErrors, drops: row.ifOutDiscards});
      if (i.samples.length > KEEP_SAMPLES) i.samples.shift();
    }
  };
  ask({pdu: "get-request", bindings: [{oid: `${OID.sysName}.0`}, {oid: `${OID.sysUpTime}.0`}]}, ([name, up]) => {
    state.sysName = name?.value ?? null; state.upTime = up?.value ?? null;
    walk(COLUMNS.map(c => OID[c]));
  });
}

export function startMonitor(node) {
  if (!node.services.monitor || node.monitorLoop) return;
  const net = node.net;
  const tick = () => {
    const cfg = node.services.monitor;
    if (!cfg || node.monitorLoop !== tick) { if (node.monitorLoop === tick) node.monitorLoop = null; return; }
    const data = dataOf(node);
    for (const address of Object.keys(data.devices)) if (!cfg.devices?.some(d => d.address === address)) delete data.devices[address];
    for (const d of cfg.devices || []) poll(node, d);
    net._after(cfg.interval ?? DEFAULT_INTERVAL, tick, true);
  };
  node.monitorLoop = tick;
  net._after(3, tick, true);
}

/** UDP 162 on the monitoring server. */
export function trapReceiver(node) {
  return (payload, packet) => {
    const m = payload?.snmp;
    if (m?.pdu !== "trap") return undefined;
    const data = dataOf(node), trap = {t: node.net.time, from: packet.src, ...decodeTrap(m)};
    data.traps.push(trap);
    if (data.traps.length > KEEP_TRAPS) data.traps.shift();
    node.log("snmp", `trap ${trap.trap} from ${trap.sysName ?? packet.src}${trap.ifName ? ` (${trap.ifName})` : ""}`);
    return undefined;
  };
}
export const trapText = t => `${t.trap === "linkDown" ? "link down" : t.trap === "linkUp" ? "link up" : t.trap === "configChange" ? "configuration changed" : t.trap}${t.ifName ? ` on ${t.ifName}` : ""}`;
/** The last trap a polled device sent: matched by its source address or its system name. */
export function lastTrap(node, address) {
  const data = node.monitorData, name = data?.devices[address]?.sysName;
  return data?.traps.findLast(t => t.from === address || (name && t.sysName === name)) ?? null;
}
