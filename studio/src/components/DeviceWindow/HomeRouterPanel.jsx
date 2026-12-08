import {useState} from "react";
import {portState, currentState, liveNetwork} from "../../store.js";
import {portsOf} from "../../ports.js";
import {homePorts, homeRouterParts} from "../../homeRouter.js";
import {stationLabel} from "../../wireless.js";

/** Front of a home router: Internet socket, four LAN sockets and the radio light, each with its link state. */
export default function HomeRouterPanel({S, n}) {
  const parts = homeRouterParts(n.name), spec = S.spec;
  const rows = homePorts(n.name).map(h => {
    const node = spec.nodes.find(x => x.name === h.node);
    const row = portsOf(node, spec, {cut: S.cut, shut: S.shut, portState: p => portState(S, h.node, p)}).find(r => r.name === h.port);
    return {...row, ...h};
  });
  const ap = liveNetwork()?.wireless?.aps().find(a => a.node === parts.ap), clients = (liveNetwork()?.wireless?.stations() || []).filter(s => s.ap === parts.ap && s.state === "associated");
  const radioOn = ap?.state === "up";
  const [sel, setSel] = useState(null);
  const row = rows.find(r => r.name === sel);
  const X = i => 112 + i * 54;
  return <div className="fp-wrap home-panel">
    <svg viewBox="0 0 420 104" role="group" aria-label={`${n.name} front panel`} className="fp">
      <rect x="2" y="14" width="416" height="84" rx="8" fill="#57858a" stroke="#1f4e5a" strokeWidth="1.5" />
      <rect x="92" y="22" width="316" height="68" rx="4" fill="#f3efe6" stroke="#1f4e5a" strokeWidth="1" />
      <path d="M26 14 20 2M394 14l6-12" stroke="#1f4e5a" strokeWidth="3" strokeLinecap="round" />
      <text x="18" y="48" className="fp-badge">Home</text><text x="18" y="62" className="fp-badge">router</text>
      {rows.map((r, i) => <g key={r.name} role="button" tabIndex={0} aria-label={`${r.name}: ${r.status}`} aria-pressed={sel === r.name} onClick={() => setSel(sel === r.name ? null : r.name)}
        onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSel(sel === r.name ? null : r.name); } }} style={{cursor: "pointer"}}>
        <rect x={X(i) - 2} y="30" width="34" height="32" rx="3" fill={i === 0 ? "#d9e4e2" : "#f3efe6"} stroke={sel === r.name ? "#0e7490" : "#1f4e5a"} strokeWidth={sel === r.name ? 2.5 : 1} />
        <rect x={X(i) + 4} y="38" width="22" height="16" rx="1.5" fill="#193c45" />
        <circle className={`led ${r.led}`} cx={X(i) + 15} cy="70" r="3.4" />
        <text x={X(i) + 15} y="83" textAnchor="middle" className="fp-label">{r.name}</text>
      </g>)}
      <g aria-label={`Radio: ${radioOn ? `${clients.length} stations` : "off"}`}>
        <path d="M378 56a14 14 0 0 1 28 0M384 56a8 8 0 0 1 16 0" fill="none" stroke="#1f4e5a" strokeWidth="2" strokeLinecap="round" transform="translate(-8 -6)" />
        <circle className={`led ${radioOn ? "green" : "off"}`} cx="384" cy="70" r="3.4" /><text x="384" y="83" textAnchor="middle" className="fp-label">Radio</text>
      </g>
    </svg>
    {row ? <div className="fp-details"><h3>{row.name}</h3><dl>
      <dt>Status</dt><dd>{row.status}</dd><dt>Plugged into</dt><dd>{row.linkedTo ? <code>{row.linkedTo}</code> : "nothing"}</dd>
      {row.reason && <><dt>Why</dt><dd>{row.reason}</dd></>}</dl></div> : <p className="fp-hint">Select a socket to see what is plugged in.</p>}
    <p>Radio: {radioOn ? `${ap.ssid}, channel ${ap.channel}, ${clients.length} station${clients.length === 1 ? "" : "s"} connected` : "off"}</p>
    {clients.length > 0 && <ul>{clients.map(c => <li key={c.node}>{c.node}: {stationLabel(c.state)}</li>)}</ul>}
  </div>;
}
