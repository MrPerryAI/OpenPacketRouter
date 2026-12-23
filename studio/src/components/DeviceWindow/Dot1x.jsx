// Wired 802.1X: the port settings of a switch and the sign-in of a PC. Both send the CLI commands shown under them.
import {useState} from "react";
import {authSessions, configureDevice, supplicantStatus, useStore} from "../../store.js";
import {wirelessWord} from "../../../../cli/src/wireless.js";

const STATUS = {authorized: "Authorized", unauthorized: "Refused", authenticating: "Checking", waiting: "Waiting"};

export function PortAuth({n, port, run}) {
  const c = n.dot1x?.ports?.[port] || {};
  const [control, setControl] = useState(c.control ?? "force-authorized"), [msg, setMsg] = useState("");
  useStore(S => S.clock?.t);   // sessions change while the network runs
  const sessions = authSessions(n.name).filter(s => s.interface === port);
  const submit = e => {
    e.preventDefault(); setMsg("");
    const f = e.currentTarget.elements, commands = [`interface ${port}`];
    const set = (on, was, yes, no) => { if (on) commands.push(yes); else if (was) commands.push(no); };
    if (control === "auto") {
      if (!f.pae.checked && !f.mab.checked) return setMsg("Choose 802.1X, MAC address, or both.");
      commands.push("switchport mode access", "authentication port-control auto");
      set(f.pae.checked, c.pae, "dot1x pae authenticator", "no dot1x pae authenticator");
      set(f.mab.checked, c.mab, "mab", "no mab");
      commands.push(`authentication host-mode ${f.hostMode.value}`);
      for (const [field, key, command] of [["guest", "guestVlan", "authentication event no-response"], ["fail", "authFailVlan", "authentication event fail"], ["critical", "criticalVlan", "authentication event server dead"]]) {
        const v = f[field].value.trim();
        if (v && !(/^\d+$/.test(v) && +v >= 1 && +v <= 4094)) return setMsg("A VLAN is a number from 1 to 4094.");
        set(v, c[key], `${command} action authorize vlan ${v}`, `no ${command}`);
      }
    } else if (control === "force-unauthorized") commands.push("switchport mode access", "authentication port-control force-unauthorized");
    else commands.push("no authentication port-control");
    run(...commands);
  };
  const vlanField = (name, label, value) => <label>{label}<input name={name} defaultValue={value ?? ""} placeholder="none" size="6"/></label>;
  return <>
    <h4 className="dw-sub">Port authentication</h4>
    <form className="dw-form row" aria-label="Port authentication" onSubmit={submit}>
      <label>Port<select value={control} onChange={e => setControl(e.target.value)}>
        <option value="force-authorized">Always open</option><option value="auto">Authenticate first</option><option value="force-unauthorized">Always closed</option></select></label>
      {control === "auto" && <>
        <label className="dw-check"><input name="pae" type="checkbox" defaultChecked={c.control ? !!c.pae : true}/> 802.1X</label>
        <label className="dw-check"><input name="mab" type="checkbox" defaultChecked={!!c.mab}/> MAC address</label>
        <label>Devices<select name="hostMode" defaultValue={c.hostMode ?? "single-host"}>
          <option value="single-host">One</option><option value="multi-host">One signs in for all</option><option value="multi-domain">One PC and one phone</option></select></label>
        {vlanField("guest", "Guest VLAN", c.guestVlan)}{vlanField("fail", "Refused VLAN", c.authFailVlan)}{vlanField("critical", "No-server VLAN", c.criticalVlan)}
      </>}
      <button type="submit">Apply</button><span className="why-off" role="note">{msg}</span>
    </form>
    {c.control === "auto" && !n.dot1x?.system && <p className="dw-note">802.1X is off for the whole switch: turn it on under Device.</p>}
    {!!sessions.length && <table className="dw-table" aria-label="Devices on this port"><thead><tr><th>MAC address</th><th>User</th><th>Status</th><th>VLAN</th></tr></thead>
      <tbody>{sessions.map(s => <tr key={s.mac}><td><code>{s.mac}</code></td><td>{s.username ?? "-"}</td><td>{s.noServer ? "No server" : STATUS[s.status]}</td><td>{s.vlan ?? "-"}</td></tr>)}</tbody></table>}
  </>;
}

/** The switch-wide on/off setting. */
export function SwitchAuth({n, run}) {
  const on = !!n.dot1x?.system;
  return <div className="dw-setting"><span>802.1X on this switch ({on ? "on" : "off"})</span>
    <button onClick={() => run(on ? "no dot1x system-auth-control" : "dot1x system-auth-control")}>{on ? "Turn off" : "Turn on"}</button></div>;
}

const PC_STATUS = {idle: "No switch has asked this PC to sign in.", starting: "Waiting for the switch.", authenticating: "Signing in.", authorized: "Signed in.", failed: "The account was refused."};

export function SupplicantSettings({n}) {
  const [error, setError] = useState("");
  useStore(S => S.clock?.t);
  const s = n.supplicant;
  const apply = command => { const r = configureDevice(n.name, [command]); setError(r.error.replace(/^%\s*/, "")); return !r.error; };
  const save = e => {
    e.preventDefault();
    const form = e.currentTarget, f = form.elements;
    if (apply(`dot1x supplicant username ${wirelessWord(f.username.value.trim())} password ${wirelessWord(f.password.value)}`)) f.password.value = "";
  };
  return <>
    <h4>802.1X sign-in on the cable</h4>
    <form className="dw-form" aria-label="802.1X sign-in" onSubmit={save}>
      <label>802.1X username<input name="username" key={s?.username} defaultValue={s?.username ?? ""} autoComplete="off" required/></label>
      <label>802.1X password<input name="password" type="password" autoComplete="new-password" required/></label>
      <button type="submit">Save</button>
      {s && <button type="button" onClick={() => apply("no dot1x supplicant")}>Turn off</button>}
    </form>
    <p className="dw-note" role="status">{s ? PC_STATUS[supplicantStatus(n.name)] : "Off."}</p>
    {error && <p role="alert">{error}</p>}
  </>;
}
