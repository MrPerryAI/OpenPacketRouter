import {useState} from "react";
import {useRunner, CommandLog} from "./Config.jsx";
import {MqttBroker} from "./IotDevice.jsx";
import {useStore, setHomeRouterSetup} from "../../store.js";
import {readSetup} from "../../homeRouter.js";
import {CHANNELS} from "../../../../engine/src/wireless-frames.js";

/** The setup page of a home router: the settings a home router's web page has, applied to its router, switch and radio. */
export default function HomeRouterSetup({node}) {
  const S = useStore();
  const [f, setF] = useState(() => readSetup(S.spec, node.name));
  const [error, setError] = useState(""), [saved, setSaved] = useState(false);
  const set = key => e => { setF({...f, [key]: e.target.type === "checkbox" ? e.target.checked : e.target.value}); setSaved(false); };
  const submit = e => {
    e.preventDefault();
    const message = setHomeRouterSetup(node.name, f);
    setError(message); setSaved(!message);
  };
  return <><form className="home-setup" onSubmit={submit}>
    <h3>Internet</h3>
    <label>Connection type<select value={f.wanType} onChange={set("wanType")}><option value="dhcp">Automatic (DHCP)</option><option value="static">Static address</option></select></label>
    {f.wanType === "static" && <>
      <label>Address and prefix<input value={f.wanAddress} onChange={set("wanAddress")} placeholder="203.0.113.2/24" required /></label>
      <label>Gateway<input value={f.wanGateway} onChange={set("wanGateway")} placeholder="203.0.113.1" /></label></>}
    <h3>Local network</h3>
    <label>Router address and prefix<input value={f.lanAddress} onChange={set("lanAddress")} required /></label>
    <label className="check"><input type="checkbox" checked={f.dhcp} onChange={set("dhcp")} /> DHCP server</label>
    {f.dhcp && <>
      <label>First address<input value={f.dhcpFirst} onChange={set("dhcpFirst")} required /></label>
      <label>Last address<input value={f.dhcpLast} onChange={set("dhcpLast")} required /></label>
      <label>Lease (seconds)<input value={f.lease} onChange={set("lease")} inputMode="numeric" required /></label></>}
    <h3>Wireless</h3>
    <label>Network name (SSID)<input value={f.ssid} onChange={set("ssid")} required /></label>
    <label>Channel<select value={f.channel} onChange={set("channel")}>{CHANNELS.map(c => <option key={c} value={c}>{c < 36 ? `${c} (2.4 GHz)` : `${c} (5 GHz)`}</option>)}</select></label>
    <label>Security<select value={f.security} onChange={set("security")}><option value="open">Open</option><option value="wpa2">WPA2 personal</option></select></label>
    {f.security === "wpa2" && <label>Passphrase<input value={f.passphrase} onChange={set("passphrase")} minLength={8} maxLength={63} required /></label>}
    <button type="submit">Save settings</button>
    {error && <p role="alert">{error}</p>}
    {saved && <p role="status">Settings saved.</p>}
    <p className="hint">Plug wired devices into LAN1 to LAN4. The cable to the Internet goes to the Internet socket.</p>
  </form>
  <Broker n={node}/></>;
}

/** The router's own MQTT broker, for the small devices at home: the same section a server has on its Services tab. */
function Broker({n}) {
  const {run, log, error} = useRunner(n);
  return <section className="home-broker" aria-label="MQTT broker"><h3>MQTT broker (optional)</h3>
    <p className="hint">Use this to pass messages between smart devices. You can leave it off for Wi-Fi.</p>
    <MqttBroker n={n} run={run}/>
    {error && <p role="alert">{error}</p>}
    {log.length > 0 && <CommandLog log={log}/>}
  </section>;
}
