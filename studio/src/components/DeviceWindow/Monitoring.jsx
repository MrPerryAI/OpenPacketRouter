// The monitoring server, the steady traffic generator and the multicast groups of a PC or server: the settings are CLI commands; what is shown comes from the
// running network.
import {groupProblem} from "../../../../engine/src/igmp.js";
import {useState, useRef} from "react";
import {servicesOf, monitoringState, useStore} from "../../store.js";

const rate = n => n >= 1e6 ? `${(n / 1e6).toFixed(2)} Mbit/s` : n >= 1000 ? `${(n / 1000).toFixed(1)} kbit/s` : `${n} bit/s`;
const W = 520, H = 200, LEFT = 62, RIGHT = 10, TOP = 8, BOTTOM = 34;
const SERIES = [{key: "in", name: "In", color: "#2a78d6"}, {key: "out", name: "Out", color: "#eb6834", dash: "6 3"}];
const niceMax = v => { if (v <= 1000) return 1000; const p = 10 ** Math.floor(Math.log10(v)); return [1, 2, 4, 5, 10].map(k => k * p).find(k => k >= v); };

/** Rate in and out over time for one interface, from the server's own samples. */
function Graph({samples, label, silent}) {
  const [at, setAt] = useState(null);
  if (samples.length < 2) return <p className="dw-note">The graph starts after two polls.</p>;
  const t0 = samples[0].t, t1 = samples.at(-1).t, max = niceMax(Math.max(...samples.flatMap(s => [s.in, s.out])));
  const [unit, div] = max >= 1e6 ? ["Mbit/s", 1e6] : ["kbit/s", 1e3];
  const x = t => LEFT + (t - t0) / (t1 - t0 || 1) * (W - LEFT - RIGHT), y = v => TOP + (1 - v / max) * (H - TOP - BOTTOM);
  const nearest = e => { const box = e.currentTarget.getBoundingClientRect(), px = (e.clientX - box.left) / box.width * W;
    setAt(samples.reduce((best, s, i) => Math.abs(x(s.t) - px) < Math.abs(x(samples[best].t) - px) ? i : best, 0)); };
  const shown = samples[at ?? samples.length - 1] || samples.at(-1);
  return <figure className="mon-graph">
    <div className="mon-legend">{SERIES.map(s => <span key={s.key}><svg width="22" height="8" aria-hidden="true"><line x1="0" y1="4" x2="22" y2="4" stroke={s.color} strokeWidth="2" strokeDasharray={s.dash}/></svg>{s.name} {rate(shown[s.key])}</span>)}
      <span>{at === null && !silent ? "latest" : `at ${Math.round(shown.t)} s`}</span></div>
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${label}: bits per second in and out over time`} onPointerMove={nearest} onPointerLeave={() => setAt(null)}>
      {[0, 0.5, 1].map(f => <g key={f}><line x1={LEFT} x2={W - RIGHT} y1={y(max * f)} y2={y(max * f)} stroke="#e4ecec"/>
        <text x={LEFT - 6} y={y(max * f) + 4} textAnchor="end">{+(max * f / div).toFixed(2)}</text></g>)}
      {[0, 0.5, 1].map(f => <text key={f} x={x(t0 + (t1 - t0) * f)} y={H - 18} textAnchor={f === 0 ? "start" : f === 1 ? "end" : "middle"}>{Math.round(t0 + (t1 - t0) * f)}</text>)}
      <text x={(LEFT + W - RIGHT) / 2} y={H - 3} textAnchor="middle">Time (s)</text>
      <text transform={`translate(12 ${(TOP + H - BOTTOM) / 2}) rotate(-90)`} textAnchor="middle">{unit}</text>
      {SERIES.map(s => <polyline key={s.key} fill="none" stroke={s.color} strokeWidth="2" strokeDasharray={s.dash} points={samples.map(p => `${x(p.t).toFixed(1)},${y(p[s.key]).toFixed(1)}`).join(" ")}/>)}
      {at !== null && <line x1={x(shown.t)} x2={x(shown.t)} y1={TOP} y2={H - BOTTOM} stroke="#98a2b3"/>}
    </svg>
    <details><summary>Values as a table</summary><table className="dw-table"><thead><tr><th>Time (s)</th><th>In</th><th>Out</th><th>Input errors</th><th>Output drops</th></tr></thead>
      <tbody>{[...samples].reverse().map(s => <tr key={s.t}><td>{Math.round(s.t)}</td><td>{rate(s.in)}</td><td>{rate(s.out)}</td><td>{s.errors}</td><td>{s.drops}</td></tr>)}</tbody></table></details>
  </figure>;
}

export function Monitoring({n, run}) {
  useStore(S => S.clock?.t);   // polls, traps and records arrive while the network runs
  const sv = servicesOf(n.name), cfg = sv.monitor || {devices: []}, {data, top, traps} = monitoringState(n.name);
  const [address, setAddress] = useState(""), [community, setCommunity] = useState(""), [picked, setPicked] = useState(null);
  const add = e => { e.preventDefault(); if (run(`monitor device ${address.trim()} community ${community.trim()}`)) setAddress(""); };
  return <>
    <form className="dw-form row" onSubmit={add}>
      <label>Device address<input value={address} onChange={e => setAddress(e.target.value)} required/></label>
      <label>Community name<input value={community} onChange={e => setCommunity(e.target.value)} required/></label>
      <button type="submit">Add device</button>
    </form>
    {!cfg.devices.length && <p className="dw-note">Add a router or switch that has an SNMP community. It is asked for its interfaces every {cfg.interval ?? 10} seconds while the network runs.</p>}
    {cfg.devices.map(d => {
      const s = data?.devices?.[d.address] || {}, rows = Object.entries(s.interfaces || {}), trap = traps?.[d.address];
      const chosen = rows.find(([k]) => picked === `${d.address}/${k}`);
      const silent = s.reachable === false, state = s.reachable === undefined || s.reachable === null ? "not polled yet" : s.reachable ? "answering"
        : s.lastAnswer === null || s.lastAnswer === undefined ? "no answer" : `no answer since ${Math.round(s.lastAnswer)} s`;
      return <section key={d.address}>
        <div className="mon-head"><h4 className="dw-sub">{s.sysName ? `${s.sysName} (${d.address})` : d.address}: {state}</h4>
          <button type="button" onClick={() => run(`no monitor device ${d.address}`)}>Stop monitoring</button></div>
        <p className="dw-note">{trap ? `Last trap: ${trap}` : "No trap received."}</p>
        {rows.length > 0 && <table className="dw-table"><thead><tr><th>Interface</th><th>Status</th><th>In</th><th>Out</th><th>Input errors</th><th>Output drops</th></tr></thead>
          <tbody>{rows.map(([k, i]) => { const last = i.samples.at(-1) || {}, id = `${d.address}/${k}`;
            return <tr key={k}><td><button type="button" aria-pressed={picked === id} title="Show the graph of this interface" onClick={() => setPicked(picked === id ? null : id)}>{i.name}</button></td>
              {silent ? <><td>unknown</td><td>-</td><td>-</td><td>-</td><td>-</td></>
                : <><td>{i.oper}</td><td>{rate(last.in ?? 0)}</td><td>{rate(last.out ?? 0)}</td><td>{i.errors ?? 0}</td><td>{i.drops ?? 0}</td></>}</tr>; })}</tbody></table>}
        {chosen ? <Graph key={picked} silent={silent} samples={chosen[1].samples} label={`${s.sysName ?? d.address} ${chosen[1].name}`}/> : rows.length > 0 && <p className="dw-note">Choose an interface to see its graph.</p>}
      </section>;
    })}
    <h4 className="dw-sub">Top talkers (NetFlow)</h4>
    <label className="dw-setting mon-collect"><input type="checkbox" checked={!!sv.netflow} onChange={e => run(e.target.checked ? "netflow collector" : "no netflow collector")}/>Collect flow records on UDP {sv.netflow || 2055}</label>
    {sv.netflow && (top?.length ? <table className="dw-table"><thead><tr><th>Source</th><th>Destination</th><th>Protocol</th><th>Port</th><th>Packets</th><th>Bytes</th></tr></thead>
      <tbody>{top.map((t, i) => <tr key={i}><td>{t.src}</td><td>{t.dst}</td><td>{({1: "ICMP", 6: "TCP", 17: "UDP"})[t.proto] ?? t.proto}</td><td>{t.dport}</td><td>{t.packets}</td><td>{t.bytes}</td></tr>)}</tbody></table>
      : <p className="dw-note">No records yet. A router sends them after its interfaces are set to count flows.</p>)}
  </>;
}

export function Traffic({n, run}) {
  useStore(S => S.clock?.t);
  const sv = servicesOf(n.name), {sent} = monitoringState(n.name);
  const [to, setTo] = useState(""), [kbit, setKbit] = useState("200"), [size, setSize] = useState("1000");
  const start = e => { e.preventDefault(); if (run(`traffic ${to.trim()} rate ${kbit}kbit size ${size}`)) setTo(""); };
  return <>
    <form className="dw-form row" onSubmit={start}>
      <label>Send to<input value={to} onChange={e => setTo(e.target.value)} placeholder="address" required/></label>
      <label>Rate (kbit/s)<input type="number" min="1" max="2000" value={kbit} onChange={e => setKbit(e.target.value)} required/></label>
      <label>Bytes per packet<input type="number" min="64" max="1472" value={size} onChange={e => setSize(e.target.value)} required/></label>
      <button type="submit">Start</button>
    </form>
    {sv.traffic?.length ? <table className="dw-table"><thead><tr><th>To</th><th>Rate</th><th>Bytes each</th><th>Packets sent</th><th/></tr></thead>
      <tbody>{sv.traffic.map(t => <tr key={t.to}><td>{t.to}</td><td>{rate(t.rate)}</td><td>{t.size ?? 1000}</td><td>{sent?.[t.to]?.packets ?? 0}</td>
        <td><button type="button" onClick={() => run(`no traffic ${t.to}`)}>Stop</button></td></tr>)}</tbody></table>
      : <p className="dw-note">No stream is running. Packets go out while the network runs.</p>}
    <p className="dw-note">In Simulation mode, the event list and a saved capture show one of these packets a second on each cable. Interface counters count every packet.</p>
  </>;
}

export function Multicast({n, run, setError}) {
  const address = useRef(null);
  useStore(S => S.clock?.t);
  const groups = servicesOf(n.name).multicast || [], {received} = monitoringState(n.name);
  const [join, setJoin] = useState(""), [to, setTo] = useState(""), [count, setCount] = useState("3");
  const refused = group => { const why = groupProblem(group); if (why) setError(`${why}.`); return !!why; };   // the command line would only say it does not know the word
  const add = e => { e.preventDefault(); const group = join.trim(); if (!refused(group) && run(`multicast join ${group}`)) setJoin(""); };
  const send = e => { e.preventDefault(); const group = to.trim(); if (!refused(group)) run(`multicast send ${group} count ${count}`); };
  return <>
    <form className="dw-form row" onSubmit={add}>
      <label>Group address<input ref={address} value={join} onChange={e => setJoin(e.target.value)} placeholder="239.1.1.1" required/></label>
      <button type="submit">Join group</button>
    </form>
    {groups.length ? <table className="dw-table" aria-label="Groups this computer is in"><thead><tr><th>Group</th><th>Datagrams received</th><th/></tr></thead>
      <tbody>{groups.map(g => <tr key={g}><td>{g}</td><td>{received?.[g] ?? 0}</td><td><button type="button" onClick={() => { run(`no multicast join ${g}`); address.current.focus(); }}>Leave</button></td></tr>)}</tbody></table>
      : <p className="dw-note">Not in any group.</p>}
    <h4 className="dw-sub">Send to a group</h4>
    <form className="dw-form row" onSubmit={send}>
      <label>Group address<input value={to} onChange={e => setTo(e.target.value)} placeholder="239.1.1.1" required/></label>
      <label>Datagrams<input type="number" min="1" max="100" value={count} onChange={e => setCount(e.target.value)} required/></label>
      <button type="submit">Send</button>
    </form>
    <p className="dw-note">For a steady stream, give the group address on the Traffic page.</p>
  </>;
}
