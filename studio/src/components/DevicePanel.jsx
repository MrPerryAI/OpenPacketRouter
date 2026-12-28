import {isPlainBox} from "../../../engine/src/models.js";
import ModemPanel from "./ModemPanel.jsx";
// The device panel: every table a device has, at the current frame (or at rest). Tables are plain data -> <Table>.
import {deleteNodes, switchPower, useStore, currentState, portState, openDeviceWindow, openConsole, frameIsOld} from "../store.js";
import {apJoinState, stationLabel, securityLabel} from "../wireless.js";
import {EditForm} from "./Editor.jsx";
import {vlanLabel} from "../vlanview.js";
import {MODELS} from "../../../engine/src/models.js";

const Table = ({head, rows}) => rows.length
  ? <table><thead><tr>{head.map(h => <th key={h}>{h}</th>)}</tr></thead>
    <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c ?? ""}</td>)}</tr>)}</tbody></table>
  : <div className="empty">No entries</div>;
const Section = ({title, head, rows}) => <><h4>{title}</h4><Table head={head} rows={rows} /></>;
const When = ({children}) => <div className="when">{children}</div>;

const ruleText = r => `${r.action} ${r.proto || "ip"} ${r.src || "any"}${r.sport !== undefined ? ":" + r.sport : ""} → ${r.dst || "any"}${r.dport !== undefined ? ":" + r.dport : ""}${r.icmpType !== undefined ? " type " + r.icmpType : ""}${r.established ? " established" : ""}`;
const OSPF_KIND = {inter: "inter-area", intra: "intra-area", e1: "external E1", e2: "external E2", discard: "area range (discard)"};
const lsaDetail = l => l.type === "router" ? `${l.abr ? "ABR " : ""}${l.asbr ? "ASBR " : ""}${l.links.length} link(s)` : l.type === "network" ? `${l.mask}, attached ${l.attached.join(" ")}` : l.type === "external" ? `${l.mask}, metric ${l.metric} (E${l.eType})` : `${l.mask || ""} metric ${l.metric}`;

/** The FW device (engine/src/firewall.js): zones, what each direction permits and how often, the connections it remembers, the detector's alerts. */
function FirewallPanel({n, fw}) {
  const zoneRows = Object.entries(Object.entries(fw.zones).reduce((z, [i, name]) => ({...z, [name]: [...(z[name] || []), i]}), {})).map(([z, ifs]) => [z, ifs.join(", ")]);
  const ids = fw.ids;
  return <>
    <When>{fw.stateful ? "Stateful: replies to permitted connections pass by themselves. Anything between zones that no rule permits is dropped without a reply." : "Stateless: every packet is judged alone, so replies need rules of their own. Anything no rule permits is dropped without a reply."}</When>
    <Section title="Zones" head={["zone", "interfaces"]} rows={zoneRows} />
    {fw.policy.map(g => <div key={`${g.from}>${g.to}`}><h4>From {g.from} to {g.to}</h4>
      <Table head={["#", "rule", "matches"]} rows={g.rules.map(r => [r.seq, ruleText(r), r.matches])} /></div>)}
    {fw.stateful && <Section title="Connections" head={["proto", "source", "destination", "zones", "state", "left"]}
      rows={fw.sessions.map(c => [c.proto, c.sourcePort === null ? c.source : `${c.source}:${c.sourcePort}`, c.destinationPort === null ? c.destination : `${c.destination}:${c.destinationPort}`, `${c.from} to ${c.to}`, c.state, `${c.secondsLeft} s`])} />}
    <When>{`Permitted ${fw.stats.permitted}, dropped ${fw.stats.dropped}.`}</When>
    {ids.enabled && <>
      <When>{`Intrusion detector: ${ids.settings.threshold} different ports or hosts within ${ids.settings.window} s raise an alert (${ids.settings.mode === "block" ? `then the source is blocked for ${ids.settings.blockTime} s` : "alert only"}).`}</When>
      <Section title="Intrusion alerts" head={["at", "kind", "source", "target", "count", "action"]} rows={ids.alerts.map(a => [`${a.time.toFixed(1)} s`, a.kind, a.source, a.target ?? "several hosts", a.count, a.action])} />
      {ids.blocked.length > 0 && <Section title="Blocked sources" head={["source", "left"]} rows={ids.blocked.map(b => [b.source, `${b.secondsLeft} s`])} />}
    </>}
  </>;
}

function Ospf6Panel({o}) {
  return <>
    <Section title="OSPFv3 neighbors" head={["router ID", "iface", "state", "role"]} rows={o.neighbors.map(x => [x.routerId, x.iface, x.state, x.role])} />
    <Section title="OSPFv3 interfaces" head={["iface", "state", "cost", "priority", "DR", "BDR", "passive"]}
      rows={o.interfaces.map(x => [x.iface, x.state, x.cost, x.priority, x.dr, x.bdr, x.passive ? "yes" : "no"])} />
    <Section title="OSPFv3 routes" head={["prefix", "cost", "via"]}
      rows={o.routes.map(x => [x.network, x.cost, x.via.map(v => `${v.gw} (${v.iface})`).join(", ")])} />
  </>;
}

function OspfPanel({d}) {
  const o = d.ospf, byArea = new Map();
  for (const l of o.lsdb || []) { const a = l.type === "external" ? "AS external" : "area " + (l.area || "0.0.0.0"); if (!byArea.has(a)) byArea.set(a, []); byArea.get(a).push(l); }
  return <>
    <When>{o.areas.length > 1 ? `Area border router (ABR) between areas ${o.areas.join(", ")}.` : `Area ${o.areas.join(", ") || "none"}.`}</When>
    <Section title="OSPF neighbors" head={["router ID", "address", "iface", "state", "role"]} rows={o.neighbors.map(x => [x.routerId, x.address, x.iface, x.state, x.role])} />
    <Section title="OSPF interfaces" head={["iface", "area", "authentication", "state", "type", "cost", "DR", "BDR"]} rows={o.interfaces.map(x => [x.iface, x.areaType === "stub" ? x.area+" stub" : x.area, x.authentication === "null" ? "none" : x.authentication, x.state, x.type, x.cost, x.dr, x.bdr])} />
    {o.asbr && <When>Autonomous system boundary router (ASBR): redistributes routes into OSPF.</When>}
    <Section title="OSPF routes" head={["network", "kind", "cost", "via"]}
      rows={o.routes.map(x => [x.network, OSPF_KIND[x.type] || x.type, x.cost, x.type === "discard" ? "discard (blackhole for the summarised range)" : x.via.map(v => `${v.gw} (${v.iface})`).join(", ")])} />
    {[...byArea].map(([a, ls]) => <Section key={a} title={`OSPF database, ${a}`} head={["type", "ID", "advertised by", "seq", "detail"]} rows={ls.map(l => [l.type, l.id, l.adv, l.seq, lsaDetail(l)])} />)}
  </>;
}

/** Tables for the routing, NAT, ACL and LLDP features a device has, from the snapshot at the current frame. */
function FeaturePanels({n, d}) {
  return <>
    {d.wifi && <Section title="Wireless" head={["SSID", "Channel", "Access point", "State"]}
      rows={[[d.wifi.ssid, d.wifi.channel, d.wifi.ap, stationLabel(d.wifi.state)]]} />}
    {d.controller && <>
      <Section title="Controller" head={["IPv4 address", "Join state", "Clients"]}
        rows={[[d.controller.controller ?? "—", apJoinState(d.controller.state), d.controller.clients]]} />
      <Section title="WLANs" head={["ID", "SSID", "VLAN", "Clients"]}
        rows={d.controller.wlans.map(w => [w.id, w.ssid, w.vlan ?? "Untagged", w.clients.length])} />
    </>}
    {d.wlc && <>
      <Section title="Lightweight access points" head={["Access point", "IPv4 address", "Join state", "Clients"]}
        rows={d.wlc.aps.map(ap => [ap.node, ap.address ?? "—", apJoinState(ap.state), ap.clients])} />
      <Section title="WLANs" head={["ID", "SSID", "Security", "VLAN", "State"]}
        rows={d.wlc.wlans.map(w => [w.id, w.ssid, securityLabel(w.security), w.vlan ?? "Untagged", w.enabled ? "Enabled" : "Disabled"])} />
    </>}
    {d.wlan && <Section title="Wireless" head={["SSID", "Channel", "Security", "Range"]}
      rows={[[d.wlan.ssid, d.wlan.channel, securityLabel(d.wlan.security), `${d.wlan.range} m`]]} />}
    {d.tcp && d.tcp.length > 0 && <Section title="TCP connections" head={["local", "remote", "state", "unacked", "queued B", "window", "retx", "fast retx"]}
      rows={d.tcp.map(c => [c.local, c.remote, c.state, c.unacked, c.pending, c.peerWindow, c.retransmits, c.fastRetransmits])} />}
    {/* a table of its own: beside the columns above, these would be off the side of the panel */}
    {d.tcp?.some(c => c.cwnd) && <Section title="TCP congestion window (segments)" head={["remote", "window", "slow-start threshold"]}
      rows={d.tcp.filter(c => c.cwnd).map(c => [c.remote, c.cwnd, c.ssthresh ?? "Not set"])} />}
    {d.vrrp && d.vrrp.length > 0 && <Section title="VRRP" head={["iface", "vrid", "virtual IP", "priority", "state", "master"]}
      rows={d.vrrp.map(g => [g.iface, g.vrid, g.ip, g.priority + (g.preempt ? "" : " (no preempt)"), g.state.toUpperCase(), g.masterIp || ""])} />}
    {d.hsrp && d.hsrp.length > 0 && <Section title="HSRP" head={["iface", "group", "virtual IP", "priority", "state", "active", "standby"]}
      rows={d.hsrp.map(g => [g.iface, g.group, g.ip, g.effectivePriority + (g.preempt ? " (preempt)" : ""), g.state.toUpperCase(), g.activeIp || "", g.standbyIp || ""])} />}
    {d.ripng && <Section title="RIPng routes" head={["prefix", "next hop", "metric", "type", "iface"]} rows={d.ripng.map(r => [r.network, r.nextHop, r.metric, r.type, r.iface])} />}
    {d.rip && <Section title="RIP routes" head={["network", "next hop", "metric", "type", "iface"]} rows={d.rip.map(r => [r.network, r.nextHop, r.metric, r.type, r.iface])} />}
    {d.ospf6 && <Ospf6Panel o={d.ospf6} />}
    {d.ospf && <OspfPanel d={d} />}
    {d.eigrp && <>
      <Section title={`EIGRP neighbors (AS ${d.eigrp.asn})`} head={["address", "iface", "hold (s)", "uptime (s)", "SRTT (ms)", "queued"]} rows={d.eigrp.neighbors.map(x => [x.address, x.iface, x.hold, x.uptime, x.srtt, x.queue])} />
      <Section title="EIGRP topology" head={["prefix", "state", "feasible distance", "paths (metric / neighbor's metric)"]}
        rows={d.eigrp.topology.map(t => [t.prefix, t.state === "A" ? "active" : "passive", t.fd ?? "inaccessible", t.paths.map(p => `${p.via ?? "connected"} (${p.metric}/${p.reported})${p.successor ? "" : p.feasible ? " feasible successor" : ""}`).join(", ")])} />
    </>}
    {d.bgp && <>
      <Section title={`BGP neighbors (AS ${d.bgp.asn})`} head={["address", "AS", "state", "router ID", "received", "advertised"]} rows={d.bgp.neighbors.map(x => [x.ip, x.remoteAs, x.state, x.routerId || "", x.received, x.advertised])} />
      <Section title="BGP table" head={["", "prefix", "from", "next hop", "AS path", "local pref", "MED"]}
        rows={d.bgp.routes.map(r => [(r.valid ? "*" : " ") + (r.best ? ">" : " "), r.prefix, r.from, r.nextHop, r.asPath || "(local)", r.localPref, r.med])} />
    </>}
    {d.dhcpConflicts?.length > 0 && <Section title="DHCP conflicts" head={["IP address","Method","Time (s)"]} rows={d.dhcpConflicts.map(x => [x.ip,x.method,+x.time.toFixed(3)])} />}
    {d.nat && <Section title="NAT translations" head={["proto", "inside global", "inside local", "outside global", "left"]}
      rows={d.nat.map(x => [x.proto, x.insideGlobal, x.insideLocal, x.outsideGlobal, x.static ? "static" : x.secondsLeft === undefined ? "" : `${x.secondsLeft} s`])} />}
    {d.firewall && <FirewallPanel n={n} fw={d.firewall} />}
    {d.qos?.map(r => <div key={`${r.port} ${r.direction}`}><h4>Policy {r.policy} <small>({r.port}, {r.direction === "in" ? "arriving" : "leaving"}{r.rate ? `, ${r.rate / 1000} kbit/s` : ""})</small></h4>
      {r.direction === "out" && !r.queued && r.classes.some(c => c.priority || c.bandwidth) && <p>This port has no line rate, so nothing waits here.</p>}
      <Table head={["class", "packets", "sent", "queue drops", "over rate", "waiting"]} rows={r.classes.map(c => [c.priority ? `${c.name} (priority)` : c.name, c.packets, c.sent, c.dropped, c.policed, c.waiting])} /></div>)}
    {n.acl && n.acl.lists && Object.entries(n.acl.lists).map(([name, rules]) => {
      const hits = d.aclHits || {};
      let prev = 0; const seqs = rules.map(r => (prev = r.seq !== undefined ? r.seq : prev + 10));   // sequence numbers: explicit, or the previous plus 10
      const binds = Object.entries(n.acl.bind || {}).flatMap(([i, b]) => Object.entries(b).filter(([, l]) => l === name).map(([dir]) => `${i} ${dir}`));
      return <div key={name}><h4>ACL {name}{binds.length > 0 && <> <small>({binds.join(", ")})</small></>}</h4>
        <Table head={["#", "rule", "hits"]} rows={rules.map((r, i) => [seqs[i], ruleText(r), hits[`${name}:${i}`] || 0]).concat([["", "implicit deny", hits[`${name}:deny`] || 0]])} /></div>;
    })}
    {d.v6 && <>
      <Section title="IPv6 addresses" head={["iface", "address"]} rows={d.v6.addrs.map(a => [a.iface, a.ip + (a.slaac ? " (SLAAC)" : a.dhcp6 ? " (DHCPv6)" : "")])} />
      {Object.entries(n.ra || {}).filter(([, r]) => r.suppress).map(([port]) => <p key={port}>Router advertisements are suppressed on {port}.</p>)}
      {d.v6.ra.length > 0 && <Section title="Router advertisements" head={["iface", "prefix", "status", "every (s)", "default router for (s)"]} rows={d.v6.ra.map(r => [r.iface, r.prefix, r.up ? "sending" : "port down", r.interval, r.routerLifetime])} />}
      {d.v6.dhcp?.some(r => r.dns || r.address) && <Section title="DHCPv6" head={["Interface", "Role", "Leased addresses", "DNS server"]}
        rows={d.v6.dhcp.map(r => [r.interface, r.mode === "client" ? "Client" : "Server", r.address ?? r.leases?.join(", "), r.dns])} />}
      {d.v6.routes.length > 0 && <Section title="IPv6 routes" head={["destination", "via"]} rows={d.v6.routes.map(r => [r.dst, r.via + (r.iface ? " on " + r.iface : "") + (r.distance > 1 ? " (distance " + r.distance + ")" : "") + (r.learned ? " (learned from a router advertisement)" : "")])} />}
      <Section title="IPv6 neighbors" head={["address", "MAC", "iface"]} rows={d.v6.neighbors.map(x => [x.ip, x.mac, x.iface])} />
    </>}
    {d.services && <>
      <h4>Services</h4>
      {d.services.ntp && <When>{`NTP server (UDP 123) at stratum ${d.services.ntp.stratum}: ${d.services.ntp.queries} client ${d.services.ntp.queries === 1 ? "query" : "queries"} answered so far.`}</When>}
      {d.services.syslog && <><When>{`Syslog receiver (UDP 514): ${d.services.syslog.length} message${d.services.syslog.length === 1 ? "" : "s"} stored.`}</When>
        <Table head={["message"]} rows={d.services.syslog.map(m => [m])} /></>}
    </>}
    {n.lldpPorts && <Section title="LLDP port settings" head={["Port", "Disabled"]} rows={Object.entries(n.lldpPorts).map(([port,dirs]) => [port,dirs.join(", ")])} />}
    {d.lldp && <Section title="LLDP neighbors" head={["iface", "system", "port", "description"]} rows={d.lldp.map(x => [x.iface, x.sysName, x.portId, x.portDescr])} />}
  </>;
}

/** A modem, and the provider's network: no tables and no console. */
function LinePanel({S, n}) {
  const rows = S.spec.links.flatMap(l => [[l[0], l[1]], [l[1], l[0]]]).filter(([end]) => end.startsWith(n.name + ":")).map(([end, peer]) => [end.slice(n.name.length + 1), peer]);
  return <>
    <When>{n.kind === "modem" ? "A modem carries frames between your Ethernet port and the provider's line. It has no address and no console."
      : "The provider's access network. Customers connect to the ports for their kind of line, and Uplink1 goes to the provider's router."}</When>
    {n.kind === "modem" && <ModemPanel key={n.name} n={n} />}
    <Section title="Ports" head={["port", "plugged into"]} rows={rows} />
  </>;
}

/** A hub has no tables: say what it does and list what is plugged in. */
function HubPanel({S, n}) {
  const rows = S.spec.links.flatMap(l => [[l[0], l[1]], [l[1], l[0]]]).filter(([end]) => end.startsWith(n.name + ":")).map(([end, peer]) => [end.slice(n.name.length + 1), peer]);
  return <>
    <When>A hub reads no addresses. It repeats every frame out of every other port, so all its ports share one collision domain at half duplex. It has no settings and no console.</When>
    <Section title="Ports" head={["port", "plugged into"]} rows={rows} />
  </>;
}

const PortCounters = ({counters}) => <Section title="Port counters" head={["port", "duplex", "collisions", "late collisions", "CRC errors", "runts"]}
  rows={Object.entries(counters).map(([p, c]) => [p, c.duplex, c.collisions, c.lateCollisions, c.crc, c.runts])} />;

function SwitchPanel({S, n, d}) {
  const left = m => m.stale ? "aged out" : `${Math.max(0, Math.round(((d.aging ? d.aging.hold : 300) - m.age) * 10) / 10)} s`;
  const ports = [...new Set(S.spec.links.flat().filter(r => typeof r === "string" && r.startsWith(n.name + ":")).map(r => r.split(":")[1]))];
  const ports0 = S.spec.links.flat().filter(r => typeof r === "string" && r.startsWith(n.name + ":")).map(r => r.split(":")[1]);
  const vlanCell = p => vlanLabel(n.vlans[p]);
  const bg = (n.stp && n.stp.bpduGuard) || {}, rg = (n.stp && n.stp.rootGuard) || {};
  const guard = (p, x) => bg[p] ? (x.state === "disabled" ? "BPDU guard: port disabled" : "BPDU guard") : rg[p] ? (x.state === "listening" ? "root guard: blocked" : "root guard") : n.stp?.loopGuard?.[p] ? "loop guard" : "";
  const guarded = d.stp && Object.keys(d.stp.ports).some(p => bg[p] || rg[p] || n.stp?.loopGuard?.[p]);
  return <>
    <h4>MAC address table</h4>
    {d.aging && <When>{`Aging time ${d.aging.time} s${d.aging.hold !== d.aging.time ? ` (shortened to ${d.aging.hold} s by a topology change)` : ""}.`}</When>}
    <Table head={n.vlans ? ["VLAN", "MAC", "port", "age", "expires in"] : ["MAC", "port", "age", "expires in"]}
      rows={(d.mac || []).map(m => (n.vlans ? [m.vlan, m.mac, m.port] : [m.mac, m.port]).concat([`${m.age} s`, left(m)]))} />
    {d.snooping && <><h4>DHCP snooping</h4><When>{`DHCP server messages are accepted only on trusted ports: ${d.snooping.trusted.join(", ") || "none"}.`}</When>
      <Table head={["port", "trusted", "server messages dropped"]} rows={ports0.map(p => [p, d.snooping.trusted.includes(p) ? "yes" : "no", d.snooping.dropped[p] || 0])} /></>}
    {d.poe && <><h4>Power over Ethernet</h4><When>{`${d.poe.used.toFixed(1)} W of ${d.poe.budget.toFixed(1)} W in use.`}</When>
      <Table head={["port", "setting", "power", "watts", "device"]} rows={d.poe.ports.filter(p => p.neighbor || p.mode !== "auto").map(p => [p.port, p.mode, p.status, p.watts.toFixed(1), p.neighbor])} /></>}
    {(d.channels || []).length > 0 && <Section title={d.channels.every(c => c.protocol === "pagp") ? "Port-channels (PAgP)" : d.channels.some(c => c.mode === "on" || c.protocol === "pagp") ? "Port-channels" : "Port-channels (LACP)"} head={["channel", "member", "link", "mux", "partner state", "bundled"]}
      rows={d.channels.flatMap(c => c.members.map(m => [`${c.name} (${c.mode === "on" ? "on" : c.protocol === "pagp" ? c.mode + (c.nonSilent ? " non-silent" : "") : c.mode + ", " + c.rate})`, m.port, m.up ? "up" : "down", m.hotStandby ? "hot standby" : m.mux, c.mode === "on" || (c.protocol === "pagp" && !m.partner) ? "—" : `0x${((c.protocol === "pagp" ? m.partner.flags : m.partner.state) || 0).toString(16)}`, m.suspended ? "suspended" : m.aggregated ? "yes" : "no"]))} />}
    {d.stp ? <>
      <h4>Spanning tree</h4>
      <When>{`Bridge ${d.stp.bridgeId} · root ${d.stp.root}${d.stp.isRoot ? " (this switch is the root)" : ` · root port ${d.stp.rootPort}, cost ${d.stp.rootCost}`}`}</When>
      <Table head={guarded ? ["port", "role", "state", "cost", "guard"] : ["port", "role", "state", "cost"]}
        rows={Object.entries(d.stp.ports).map(([p, x]) => guarded ? [p, x.role, x.state, x.cost, guard(p, x)] : [p, x.role, x.state, x.cost])} />
    </> : <Section title="Ports" head={n.vlans ? ["port", "state", "VLAN"] : ["port", "state"]}
      rows={ports.map(p => n.vlans ? [p, portState(S, n.name, p), vlanCell(p)] : [p, portState(S, n.name, p)])} />}
  </>;
}

export default function DevicePanel() {
  const S = useStore();
  if (S.also.length) {
    const names = [S.selected, ...S.also];
    return <section id="device" className="device">
      <h2>{names.length} devices selected</h2>
      <p>{names.join(", ")}</p>
      <button className="del" onClick={() => deleteNodes(names)}>Delete {names.length} devices</button>
    </section>;
  }
  const n = S.spec && S.spec.nodes.find(x => x.name === S.selected);
  if (!n) return <section id="device" className="device"><h2>Device</h2><p className="hint">Select a device to see its addresses and tables.</p></section>;
  const st = currentState(S), d = (st && st[n.name]) || {};
  const framed = S.step >= 0 && S.sim.steps[S.step] && S.sim.steps[S.step].state;
  const when = framed ? `As frame ${S.step + 1} leaves, at t = ${S.sim.steps[S.step].t.toFixed(3)} s.${frameIsOld(S) ? " Press Follow newest to see the network now." : ""}` :
    `Current network state, t = ${S.clock.t.toFixed(1)} s. Tables age and fill as time passes.`;
  return <section id="device" className="device">
    <h2>Device</h2>
    <h3>{n.hostname || n.name} <small>{["WLC", "LAP"].includes(n.model) ? MODELS[n.model].title : n.kind}{n.hostname && n.hostname !== n.name ? ` · id ${n.name}` : ""}</small></h3>
    <button onClick={() => switchPower(n.name)}>Turn power {n.powerOff ? "on" : "off"}</button>
    <button onClick={e => { e.currentTarget.focus(); openDeviceWindow(n.name); }}>Open device</button>
    <When>{when}</When>
    {n.powerOff && <p className="hint">{n.hostname || n.name} is turned off.</p>}
    {n.bootMonitor && <p className="hint">{n.hostname || n.name} stopped while starting and waits at its console.</p>}
    {d.unpowered && !n.powerOff && !n.bootMonitor && <p className="hint">No power. Connect it to a port that supplies power, or plug in its own supply in its Physical tab.</p>}
    {d.counters && <PortCounters counters={d.counters} />}
    {n.kind === "hub" && <HubPanel S={S} n={n} />}
    {(n.kind === "modem" || n.kind === "cloud") && <LinePanel S={S} n={n} />}
    {n.kind === "switch" && <SwitchPanel S={S} n={n} d={d} />}
    {!isPlainBox(n.kind) && (n.kind !== "switch" || d.ifaces?.length > 0) && <>
      <Section title="Interfaces" head={["iface", "address", "MAC"]} rows={(d.ifaces || []).map(i => [i.native ? i.name+" (native)" : i.name, i.ip, i.mac])} />
      {d.tunnels && <Section title="Tunnels" head={["iface", "source", "destination", "line protocol"]} rows={d.tunnels.map(t => [t.name, t.source, t.destination, t.state])} />}
      {d.ike?.length > 0 && <Section title="IKE" head={["peer", "version", "state"]} rows={d.ike.map(x => [x.peer, x.version, x.state])} />}
      {d.ipsec?.length > 0 && <Section title="IPsec" head={["iface", "peer", "traffic", "state", "encrypted / decrypted"]} rows={d.ipsec.map(f => [f.iface, f.peer, f.traffic, f.state, `${f.encaps} / ${f.decaps}`])} />}
      <Section title="Routing table" head={["destination", "via", "iface"]} rows={(S.sim.routes[n.name] || []).map(r => [r.dst, r.via, r.iface])} />
      <Section title="ARP cache" head={["IP", "MAC", "iface"]} rows={(d.arp || []).map(a => [a.ip, a.mac, a.iface])} />
      {n.services && n.services.dhcp && <Section title="DHCP leases" head={["MAC", "IP"]} rows={(d.leases || []).map(l => [l.mac, l.ip])} />}
    </>}
    <FeaturePanels n={n} d={d} />
    <EditForm n={n} spec={S.spec} />
    {!isPlainBox(n.kind) && <button className="open-console" data-console={n.name} onClick={e => { e.currentTarget.focus(); openConsole(n.name); }}>Open console on {n.name}</button>}
  </section>;
}
