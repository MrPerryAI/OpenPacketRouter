import {useState} from "react";
import {configureDevice, liveNetwork} from "../../store.js";
import {wirelessWord} from "../../../../cli/src/wireless.js";
import {CHANNELS} from "../../../../engine/src/wireless-frames.js";
import {stationLabel} from "../../wireless.js";
import {STANDARDS, widthsOf} from "../../../../engine/src/radio.js";

/** Settings of an access point: the same `wlan` commands the CLI takes, entered in a form. */
export default function AccessPoint({node}) {
  const w = node.wlan || {};
  const [ssid, setSsid] = useState(w.ssid || "");
  const [channel, setChannel] = useState(String(w.channel || 6));
  const [secure, setSecure] = useState(w.security && w.security !== "open");
  const [psk, setPsk] = useState(w.security?.wpa2psk || "");
  const [vlan, setVlan] = useState(w.vlan === undefined ? "" : String(w.vlan));
  const [standard, setStandard] = useState(w.standard || "");
  const [width, setWidth] = useState(String(w.width || 20));
  const widths = standard ? widthsOf(standard, Number(channel)) : [];
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const radio = liveNetwork()?.wireless;
  const clients = (radio?.stations() || []).filter(s => s.ap === node.name);
  function apply(event) {
    event.preventDefault();
    const commands = [`wlan ssid ${wirelessWord(ssid)}`, `wlan channel ${channel}`,
      ...(standard ? [`wlan standard ${standard}`, widths.includes(Number(width)) && Number(width) > 20 ? `wlan width ${width}` : "no wlan width"] : ["no wlan standard"]),
      secure ? `wlan security wpa2-psk ${wirelessWord(psk)}` : "wlan security open",
      vlan.trim() ? `wlan vlan ${vlan.trim()}` : "no wlan vlan"];
    const {error} = configureDevice(node.name, commands);
    setError(error ? error.replace(/^%\s*/, "") : "");
    setSaved(!error);
  }
  return <>
    <h3>Wireless network</h3>
    <form className="dw-form ap-form" onSubmit={apply} onChange={() => setSaved(false)}>
      <label>SSID<input value={ssid} onChange={e => setSsid(e.target.value)} autoComplete="off" required /></label>
      <label>Channel<select value={channel} onChange={e => setChannel(e.target.value)}>
        {CHANNELS.map(c => <option key={c} value={c}>{c < 36 ? `${c} (2.4 GHz)` : `${c} (5 GHz)`}</option>)}</select></label>
      <label>Standard<select value={standard} onChange={e => setStandard(e.target.value)}>
        <option value="">Not set</option>{STANDARDS.map(s => <option key={s} value={s}>{s}</option>)}</select></label>
      {widths.length > 1 && <label>Channel width<select value={widths.includes(Number(width)) ? width : "20"} onChange={e => setWidth(e.target.value)}>
        {widths.map(x => <option key={x} value={x}>{x} MHz</option>)}</select></label>}
      <label>Security<select value={secure ? "wpa2" : "open"} onChange={e => setSecure(e.target.value === "wpa2")}>
        <option value="open">Open</option><option value="wpa2">WPA2 personal</option></select></label>
      {secure && <label>Passphrase<input value={psk} onChange={e => setPsk(e.target.value)} autoComplete="off" required minLength={8} maxLength={63} /></label>}
      <label>VLAN<input value={vlan} onChange={e => setVlan(e.target.value)} inputMode="numeric" placeholder="none" /></label>
      <button type="submit">Apply</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {saved && <p role="status">Settings applied.</p>}
    <h4>Associated stations</h4>
    {clients.length ? <table className="dw-table"><thead><tr><th scope="col">Station</th><th scope="col">MAC address</th><th scope="col">State</th>{clients.some(c => c.signal !== undefined) && <><th scope="col">Signal</th><th scope="col">Speed</th></>}</tr></thead>
      <tbody>{clients.map(c => <tr key={c.node}><td>{c.node}</td><td><code>{c.mac}</code></td><td>{stationLabel(c.state)}</td>
        {clients.some(x => x.signal !== undefined) && <><td>{c.signal === undefined ? "" : `${c.signal} dBm`}</td><td>{c.rate ? `${c.standard}, ${c.rate} Mb/s` : ""}</td></>}</tr>)}</tbody></table>
      : <p>No stations have this network selected.</p>}
  </>;
}
