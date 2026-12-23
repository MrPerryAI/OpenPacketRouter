// The Device tab of a lamp, lock, sensor, camera, PLC or operator panel (engine/src/things.js): what it is doing, the switches
// and happenings of the real room, and its few settings. MqttBroker is the matching section of a server's Services tab.
import {useState} from "react";
import {cliState, runApplication, useStore} from "../../store.js";
import {useRunner, CommandLog, Why} from "./Config.jsx";
import {DEVICES, POINTS, defaultTopic} from "../../../../engine/src/things.js";
import {validTopic, validFilter, COMPARISONS} from "../../../../engine/src/mqtt.js";

const ADDRESS = /^((25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(25[0-5]|2[0-4]\d|1?\d?\d)$/;
const WORD = /^[!-~]{1,64}$/;
const numbers = Array.from({length: POINTS}, (_, i) => i);

/** A form of named fields: `commands(values)` returns the command lines to run, or a sentence that says what is wrong. */
function Settings({label, run, commands, button, keep, children}) {
  const [problem, setProblem] = useState("");
  return <form className="dw-form row" aria-label={label} noValidate onSubmit={event => {
    event.preventDefault();
    const form = event.currentTarget;
    const lines = commands(Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, v.trim()])));
    setProblem(typeof lines === "string" ? lines : "");
    if (typeof lines !== "string" && lines.length && run(...lines) && !keep) form.reset();
  }}>{children}<button>{button}</button><Why>{problem}</Why></form>;
}

function Lights({label, values}) {
  return <tr><th scope="row">{label}</th>{values.map((v, i) => <td key={i}>{label === "Registers" ? v : v ? "on" : "off"}</td>)}</tr>;
}

export default function IotDevice({n}) {
  const links = useStore().spec?.links;   // and draw again as the network runs
  const {run, log, error} = useRunner(n);
  const [failed, setFailed] = useState("");
  const s = cliState(n.name).iot, device = DEVICES[n.model];
  const act = what => { const r = runApplication(n.name, {do: "device", ...what}); setFailed(r.ok ? "" : r.error); return r.ok; };
  if (!s) return <p className="fp-hint">The device is not running.</p>;
  const iot = n.iot || {}, wireless = n.wifi !== undefined;
  // Joining a wireless network puts a radio in the port's place, and a cable in the port comes out.
  const cabled = (links || []).some(l => l.slice(0, 2).some(end => end.startsWith(`${n.name}:`)));
  const state = s.type === "lamp" ? `The lamp is ${s.on ? "on" : "off"}.` : s.type === "lock" ? `The door is ${s.locked ? "locked" : "unlocked"}.`
    : s.type === "motion" ? (s.motion ? "Movement detected." : "No movement.") : s.type === "temperature" ? `${s.temperature} degrees Celsius`
    : s.type === "camera" ? (s.recording ? "Recording." : "Not recording.") : "";
  return <div className="iot-device">
    {state && <p className="iot-state" role="status">{state}</p>}
    {s.type === "lamp" && <button onClick={() => act({command: "toggle"})}>{s.on ? "Switch off" : "Switch on"}</button>}
    {s.type === "camera" && <button onClick={() => act({command: "toggle"})}>{s.recording ? "Stop recording" : "Start recording"}</button>}
    {s.type === "lock" && <button onClick={() => act({command: s.locked ? "unlock" : "lock"})}>{s.locked ? "Unlock" : "Lock"}</button>}
    {s.type === "motion" && <button onClick={() => act({motion: true})}>Make something move</button>}
    {s.type === "temperature" && <Settings label="Room temperature" button="Set" keep run={line => act({temperature: +line})}
      commands={f => /^-?\d{1,3}(\.\d)?$/.test(f.degrees) && +f.degrees >= -40 && +f.degrees <= 125 ? [f.degrees] : "Enter degrees from -40 to 125."}>
      <label>Room temperature<input name="degrees" inputMode="decimal" size="6" defaultValue={s.temperature}/></label></Settings>}
    {s.type === "plc" && <>
      <fieldset className="iot-points"><legend>Signals on the inputs</legend>{numbers.map(i =>
        <label key={i} className="dw-check"><input type="checkbox" checked={s.inputs[i]} onChange={e => act({input: i, value: e.target.checked})}/> Input {i}</label>)}</fieldset>
      <table className="dw-table" aria-label="Outputs and registers"><thead><tr><th/>{numbers.map(i => <th key={i} scope="col">{i}</th>)}</tr></thead>
        <tbody><Lights label="Outputs" values={s.coils}/><Lights label="Registers" values={s.registers}/></tbody></table>
      <p className="dw-note">Outputs and registers are changed over the network with Modbus TCP, which asks for no password. Anyone who can reach port 502 can change them.</p>
    </>}
    {s.type === "hmi" && <>
      {s.problem && <p role="status">{s.plc ? `The PLC cannot be read: ${s.problem}.` : "No PLC address is set."}</p>}
      {s.coils && <>
        <table className="dw-table" aria-label="PLC values"><thead><tr><th/>{numbers.map(i => <th key={i} scope="col">{i}</th>)}</tr></thead>
          <tbody>{s.inputs && <Lights label="Inputs" values={s.inputs.map(Boolean)}/>}<Lights label="Outputs" values={s.coils.map(Boolean)}/>{s.registers && <Lights label="Registers" values={s.registers}/>}</tbody></table>
        <fieldset className="iot-points"><legend>Switch the outputs</legend>{numbers.map(i =>
          <label key={i} className="dw-check"><input type="checkbox" checked={!!s.coils[i]} onChange={e => act({write: {table: "coils", address: i, value: e.target.checked ? 1 : 0}})}/> Output {i}</label>)}</fieldset>
        <Settings label="Write a register" button="Write" run={(number, value) => act({write: {table: "registers", address: +number, value: +value}})}
          commands={f => /^\d{1,5}$/.test(f.value) && +f.value <= 65535 ? [f.number, f.value] : "Enter a whole number from 0 to 65535."}>
          <label>Register<select name="number">{numbers.map(i => <option key={i}>{i}</option>)}</select></label>
          <label>Value<input name="value" inputMode="numeric" size="6"/></label></Settings>
      </>}
    </>}
    {failed && <p role="alert">{failed}</p>}

    <h3>Wi-Fi</h3>
    {cabled && <p className="dw-note">Connecting takes the cable out of this device.</p>}
    <Settings label="Wi-Fi network" button="Connect" keep run={run} key={`${n.wifi?.ssid}/${n.wifi?.psk}`}
      commands={f => !f.ssid || /\s/.test(f.ssid + f.psk) ? "Enter the network name and passphrase without spaces." : f.psk && f.psk.length < 8 ? "A passphrase has at least 8 characters." : [f.psk ? `wifi ssid ${f.ssid} psk ${f.psk}` : `wifi ssid ${f.ssid}`]}>
      <label>Network name (SSID)<input name="ssid" defaultValue={n.wifi?.ssid || ""} spellCheck={false}/></label>
      <label>Passphrase<input name="psk" type="password" defaultValue={n.wifi?.psk || ""}/></label></Settings>
    {wireless && <button onClick={() => run("no wifi radio")}>Use a cable instead</button>}
    {device.mqtt && <>
      <h3>MQTT</h3>
      <p>{!iot.broker ? "No broker set." : s.connected ? "Connected to the broker." : `Not connected: ${s.problem}.`}</p>
      <Settings label="MQTT settings" button="Apply" keep run={run} key={JSON.stringify(iot)} commands={f => {
        if (f.broker && !ADDRESS.test(f.broker)) return "Enter the broker's IPv4 address.";
        if (f.topic && (!validTopic(f.topic) || f.topic.endsWith("/"))) return "A topic has no spaces, + or #, and does not end with /.";
        if ((f.username && !WORD.test(f.username)) || (f.password && !WORD.test(f.password))) return "The user name and password are one word each.";
        if (!f.username !== !f.password) return "Give both a user name and a password, or neither.";
        return [f.broker ? `iot broker ${f.broker}` : iot.broker ? "no iot broker" : "", f.topic ? `iot topic ${f.topic}` : iot.topic ? "no iot topic" : "",
          f.username ? `iot login ${f.username} ${f.password}` : iot.username ? "no iot login" : ""].filter(Boolean);
      }}>
        <label>Broker address<input name="broker" defaultValue={iot.broker || ""} spellCheck={false}/></label>
        <label>Topic<input name="topic" defaultValue={iot.topic || ""} placeholder={defaultTopic(n.name)} spellCheck={false}/></label>
        <label>User name<input name="username" defaultValue={iot.username || ""} autoComplete="off" spellCheck={false}/></label>
        <label>Password<input name="password" type="password" defaultValue={iot.password || ""} autoComplete="new-password"/></label></Settings>
      <p className="dw-note">It reports on <code>{s.topic}/state</code>{device.commands.length ? <> and takes commands on <code>{s.topic}/set</code></> : null}.</p>
    </>}
    {s.type === "hmi" && <>
      <h3>PLC</h3>
      <Settings label="PLC address" button="Apply" keep run={run} key={iot.plc || ""} commands={f => !f.plc ? (iot.plc ? ["no iot plc"] : []) : ADDRESS.test(f.plc) ? [`iot plc ${f.plc}`] : "Enter the PLC's IPv4 address."}>
        <label>PLC address<input name="plc" defaultValue={iot.plc || ""} spellCheck={false}/></label></Settings>
    </>}
    <Address n={n} run={run}/>
    {error && <pre role="alert">{error}</pre>}
    <CommandLog log={log}/>
  </div>;
}

/** The device's address: from DHCP, or typed here. */
function Address({n, run}) {
  const port = Object.keys(n.ifaces || {})[0] ?? (n.wifi !== undefined ? "Wlan0" : "FastEthernet0");
  const set = n.ifaces?.[port] ?? "", live = (cliState(n.name).interfaces || []).find(i => i.name === port);
  return <>
    <h3>IP address</h3>
    <p>{live?.address ? <>Address now: <code>{live.address}</code></> : "No address yet."}</p>
    <Settings label="IP address" button="Apply" keep run={run} key={`${set}/${n.gw}`} commands={f => {
      const m = /^(.+)\/(\d{1,2})$/.exec(f.address);
      if (f.address && f.address !== "dhcp" && !(m && ADDRESS.test(m[1]) && +m[2] <= 32)) return "Write dhcp, or an address with its prefix, such as 192.168.20.21/24.";
      if (f.gateway && !ADDRESS.test(f.gateway)) return "Enter the gateway's IPv4 address.";
      return [`interface ${port}`, f.address ? `ip address ${f.address}` : "no ip address", "exit", ...(f.gateway ? [`ip default-gateway ${f.gateway}`] : n.gw ? ["no ip default-gateway"] : [])];
    }}>
      <label>Address or dhcp<input name="address" defaultValue={set} spellCheck={false}/></label>
      <label>Default gateway<input name="gateway" defaultValue={n.gw || ""} spellCheck={false}/></label></Settings>
  </>;
}

/** The MQTT broker section of a server's or router's Services tab. */
export function MqttBroker({n, run}) {
  useStore();   // draw again as the network runs
  const config = n.services?.mqtt, live = cliState(n.name).mqtt || {clients: [], topics: []};
  if (!config) return <>
    <p className="dw-note">A broker passes MQTT messages between devices: each one sends to a topic, and whoever listens to that topic receives it.</p>
    <button onClick={() => run("mqtt broker")}>Turn on the broker</button></>;
  return <>
    <button onClick={() => run("no mqtt broker")}>Turn off the broker</button>
    <h4>Users</h4>
    {config.users ? <ul>{Object.keys(config.users).map(name => <li key={name}>{name} <button aria-label={`Remove user ${name}`} onClick={() => run(`no mqtt user ${name}`)}>Remove</button></li>)}</ul>
      : <p>No users: anyone who can reach the broker is let in.</p>}
    <Settings label="Add a user" button="Save user" run={run} commands={f => WORD.test(f.name) && WORD.test(f.password) ? [`mqtt user ${f.name} ${f.password}`] : "The user name and password are one word each."}>
      <label>User name<input name="name" autoComplete="off" spellCheck={false}/></label><label>Password<input name="password" type="password" autoComplete="new-password"/></label></Settings>
    <h4>Rules</h4>
    {config.rules ? <ol>{config.rules.map((r, i) => <li key={i}>When <code>{r.topic}</code> {r.is} {r.value}, send <code>{r.send}</code> to <code>{r.to}</code> <button aria-label={`Remove rule ${i + 1}`} onClick={() => run(`no mqtt rule ${i + 1}`)}>Remove</button></li>)}</ol>
      : <p>No rules.</p>}
    <Settings label="Add a rule" button="Add rule" run={run} commands={f => !validFilter(f.topic) ? "Enter the topic to watch, such as home/motion1/state."
      : !WORD.test(f.value) || !WORD.test(f.send) ? "The value and the message are one word each." : !validTopic(f.to) ? "Enter the topic to send to, without + or #."
      : [`mqtt rule ${f.topic} ${f.is} ${f.value} send ${f.send} ${f.to}`]}>
      <label>When topic<input name="topic" spellCheck={false}/></label>
      <label>Compares<select name="is">{COMPARISONS.map(c => <option key={c}>{c}</option>)}</select></label>
      <label>Value<input name="value" spellCheck={false}/></label>
      <label>Send<input name="send" spellCheck={false}/></label>
      <label>To topic<input name="to" spellCheck={false}/></label></Settings>
    <h4>Connected clients</h4>
    {live.clients.length ? <table className="dw-table" aria-label="Connected clients"><thead><tr><th>Client</th><th>Address</th><th>Listening to</th></tr></thead>
      <tbody>{live.clients.map(c => <tr key={c.id}><td>{c.id}</td><td>{c.address}</td><td>{c.subscriptions.join(", ") || "nothing"}</td></tr>)}</tbody></table> : <p>None.</p>}
    <h4>Last message on each topic</h4>
    {live.topics.length ? <table className="dw-table" aria-label="Topics"><thead><tr><th>Topic</th><th>Message</th><th>Kept</th></tr></thead>
      <tbody>{live.topics.map(t => <tr key={t.topic}><td>{t.topic}</td><td>{t.payload}</td><td>{t.retained ? "yes" : "no"}</td></tr>)}</tbody></table> : <p>No messages yet.</p>}
  </>;
}
