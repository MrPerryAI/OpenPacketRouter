import {useState} from "react";
import {configureDevice, liveNetwork} from "../../store.js";
import {wirelessWord} from "../../../../cli/src/wireless.js";
import {securityLabel, stationLabel} from "../../wireless.js";
import {STANDARDS} from "../../../../engine/src/radio.js";

export default function Wireless({node}) {
  const radio = liveNetwork()?.wireless;
  const station = radio?.stations().find(s => s.node === node.name);
  const networks = radio?.networks(node.name) || [];
  const [ssid, setSsid] = useState(node.wifi?.ssid || "");
  const [security, setSecurity] = useState(() => node.wifi?.enterprise ? "WPA2-Enterprise" : node.wifi?.psk !== undefined ? "WPA2-PSK" : "open");
  const [username, setUsername] = useState(node.wifi?.enterprise?.username || "");
  const [psk, setPsk] = useState("");
  const [error, setError] = useState("");
  function change(command) {
    const {error} = configureDevice(node.name, [command]);
    setError(error.replace(/^%\s*/, ""));
    if (!error) setPsk("");
  }
  return <>
    <h3>Wireless</h3>
    <p role="status">{stationLabel(station?.state)}{station?.ssid ? ` · ${station.ssid}` : ""}{station?.signal === undefined ? "" : ` · ${station.signal} dBm`}{station?.rate ? ` · ${station.standard}, ${station.rate} Mb/s` : ""}</p>
    <div className="dw-form"><label>Adapter standard<select value={node.wifi?.standard || ""} onChange={event => change(event.target.value ? `wifi standard ${event.target.value}` : "no wifi standard")}>
      <option value="">Not set</option>{STANDARDS.map(s => <option key={s} value={s}>{s}</option>)}</select></label></div>
    <h4>Networks in range</h4>
    {networks.length ? <table className="dw-table"><thead><tr><th scope="col">SSID</th><th scope="col">Channel</th><th scope="col">Security</th></tr></thead>
      <tbody>{networks.map(network => <tr key={network.bssid}>
        <td><button type="button" onClick={() => { setSsid(network.ssid); setSecurity(network.security); setPsk(""); setError(""); }}>{network.ssid}</button></td>
        <td>{network.channel}</td><td>{securityLabel(network.security)}</td>
      </tr>)}</tbody></table> : <p>No networks in range.</p>}
    <form className="dw-form" onSubmit={event => {
      event.preventDefault();
      const auth = security === "WPA2-Enterprise" ? ` username ${wirelessWord(username)} password ${wirelessWord(psk)}` :
        security === "WPA2-PSK" && psk ? ` psk ${wirelessWord(psk)}` : "";
      change(`wifi ssid ${wirelessWord(ssid)}${auth}`);
    }}>
      <label>SSID<input value={ssid} onChange={event => setSsid(event.target.value)} autoComplete="off" required /></label>
      <label>Security<select value={security} onChange={event => { setSecurity(event.target.value); setPsk(""); }}>
        <option value="open">Open</option><option value="WPA2-PSK">WPA2 personal</option><option>WPA2-Enterprise</option>
      </select></label>
      {security === "WPA2-Enterprise" && <label>Username<input value={username} onChange={event => setUsername(event.target.value)} autoComplete="username" required /></label>}
      {security !== "open" && <label>{security === "WPA2-Enterprise" ? "Password" : "Passphrase"}
        <input type="password" value={psk} onChange={event => setPsk(event.target.value)} autoComplete="off" required={security === "WPA2-Enterprise"} />
      </label>}
      <button type="submit">Connect</button>
      {station?.ssid && <button type="button" className="wireless-clear" onClick={() => change("wifi disconnect")}>Forget network</button>}
    </form>
    {error && <p role="alert">{error}</p>}
  </>;
}
