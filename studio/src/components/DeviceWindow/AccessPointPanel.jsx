import {portState, currentState, liveNetwork} from "../../store.js";
import {PowerSupply} from "./Power.jsx";
import {portsOf, unpoweredNames} from "../../ports.js";
import {apJoinState, stationLabel} from "../../wireless.js";

/** Front of an access point: the Ethernet socket and a radio light with the stations on it. */
export default function AccessPointPanel({S, n}) {
  const controller = n.model === "WLC", lightweight = n.model === "LAP";
  const port = controller ? "GigabitEthernet0" : "Ethernet0";
  const eth = portsOf(n, S.spec, {cut: S.cut, shut: S.shut, portState: p => portState(S, n.name, p), unpowered: unpoweredNames(currentState(S))}).find(r => r.name === port);
  const net = liveNetwork()?.wireless, ap = net?.aps().find(a => a.node === n.name), clients = (net?.stations() || []).filter(s => s.ap === n.name && s.state === "associated");
  const lap = lightweight && net?.lightweightAps().find(ap => ap.node === n.name);
  const radioOn = ap?.state === "up";
  return <div className="fp-wrap home-panel">
    <svg viewBox="0 0 420 104" role="group" aria-label={`${n.name} front panel`} className="fp">
      <rect x="2" y="14" width="416" height="84" rx="8" fill="#57858a" stroke="#1f4e5a" strokeWidth="1.5" />
      <rect x="92" y="22" width="316" height="68" rx="4" fill="#f3efe6" stroke="#1f4e5a" strokeWidth="1" />
      <g aria-label={controller ? "Wireless LAN controller" : lightweight ? "Lightweight access point" : "Access point"}>
        <text x="18" y="51" className="fp-badge">{controller ? "Wireless LAN" : lightweight ? "Lightweight" : "Access"}</text>
        <text x="18" y="66" className="fp-badge">{controller ? "controller" : lightweight ? "access point" : "point"}</text>
      </g>
      <g aria-label={`Ethernet: ${eth?.status}`}>
        <rect x="140" y="30" width="34" height="32" rx="3" fill="#f3efe6" stroke="#1f4e5a" /><rect x="146" y="38" width="22" height="16" rx="1.5" fill="#193c45" />
        <circle className={`led ${eth?.led || "off"}`} cx="157" cy="70" r="3.4" /><text x="157" y="83" textAnchor="middle" className="fp-label">Ethernet</text>
      </g>
      {!controller && <g aria-label={`Radio: ${radioOn ? "on" : "off"}`}>
        <path d="M318 54a14 14 0 0 1 28 0M324 54a8 8 0 0 1 16 0" fill="none" stroke="#1f4e5a" strokeWidth="2" strokeLinecap="round" />
        <circle className={`led ${radioOn ? "green" : "off"}`} cx="332" cy="70" r="3.4" /><text x="332" y="83" textAnchor="middle" className="fp-label">Radio</text>
      </g>}
    </svg>
    {!controller && <PowerSupply n={n}/>}
    <p>Ethernet: {eth?.linkedTo ? <code>{eth.linkedTo}</code> : "nothing plugged in"}</p>
    {lightweight && <><p>Controller: {n.controller || "none"}</p><p>Join state: {apJoinState(lap?.state)}</p></>}
    {!controller && <p>Radio: {ap ? `${lightweight ? `${lap.wlans.length} WLANs` : ap.ssid}, channel ${ap.channel}, ${clients.length} station${clients.length === 1 ? "" : "s"} connected` : currentState(S)?.[n.name]?.unpowered ? "off" : "no network set up"}</p>}
    {clients.length > 0 && <ul>{clients.map(c => <li key={c.node}>{c.node}: {stationLabel(c.state)}</li>)}</ul>}
  </div>;
}
