import {useState} from "react";
import {configureDevice, liveNetwork} from "../../store.js";
import {wirelessWord} from "../../../../cli/src/wireless.js";
import {securityLabel, stationLabel} from "../../wireless.js";

export default function Wireless({node}) {
  const [ssid, setSsid] = useState(node.wifi?.ssid || "");
  const [psk, setPsk] = useState("");
  const [error, setError] = useState("");
  const radio = liveNetwork()?.wireless;
  const station = radio?.stations().find(s => s.node === node.name);
  const networks = radio?.networks(node.name) || [];
  function change(command) {
    const {error} = configureDevice(node.name, [command]);
    setError(error.replace(/^%\s*/, ""));
    if (!error) setPsk("");
  }
  return <>
    <h3>Wireless</h3>
    <p role="status">{stationLabel(station?.state)}{station?.ssid ? ` · ${station.ssid}` : ""}</p>
    <h4>Networks in range</h4>
    {networks.length ? <table className="dw-table"><thead><tr><th scope="col">SSID</th><th scope="col">Channel</th><th scope="col">Security</th></tr></thead>
      <tbody>{networks.map(network => <tr key={network.bssid}>
        <td><button type="button" onClick={() => { setSsid(network.ssid); setPsk(""); setError(""); }}>{network.ssid}</button></td>
        <td>{network.channel}</td><td>{securityLabel(network.security)}</td>
      </tr>)}</tbody></table> : <p>No networks in range.</p>}
    <form className="dw-form" onSubmit={event => {
      event.preventDefault();
      change(`wifi ssid ${wirelessWord(ssid)}${psk ? ` psk ${wirelessWord(psk)}` : ""}`);
    }}>
      <label>SSID<input value={ssid} onChange={event => setSsid(event.target.value)} autoComplete="off" required /></label>
      <label>Passphrase<input type="password" value={psk} onChange={event => setPsk(event.target.value)} autoComplete="off" /></label>
      <button type="submit">Connect</button>
      {station?.ssid && <button type="button" className="wireless-clear" onClick={() => change("wifi disconnect")}>Forget network</button>}
    </form>
    {error && <p role="alert">{error}</p>}
  </>;
}
