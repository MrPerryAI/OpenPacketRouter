import {useState} from "react";
import {maskSecrets} from "../../secrets.js";
import {configureDevice, getState} from "../../store.js";
import {protocolOn, route6Command} from "../../editor.js";
import {addressText, furtherCommand, furtherOf, takesFurther, withoutAddress} from "../../further-address.js";
import {PortPower} from "./Power.jsx";
import {PortAuth, SwitchAuth} from "./Dot1x.jsx";
import {poePorts} from "../../../../engine/src/poe.js";
import {isLayer2, MODELS} from "../../../../engine/src/models.js";
import {layer2Warning} from "../../../../engine/src/layer2.js";

/** A control the student cannot use right now says why, in words next to it (and as its tooltip). */
export const Why = ({children}) => children ? <span className="why-off" role="note">{children}</span> : null;

/** One text field with its own Apply button. `reason` disables it and says why. */
export function Field({label, value = "", apply, placeholder, action = "Apply", reason, name = "value", extra, problem}) {
  return <form className="dw-form" onSubmit={e => { e.preventDefault(); if (!reason) apply(e.currentTarget.elements[name].value.trim()); }}>
    <label>{label}<input name={name} key={value} defaultValue={value} placeholder={placeholder} spellCheck={false} disabled={!!reason}/></label>
    <button disabled={!!reason} title={reason || undefined}>{action}</button>{extra}<Why>{reason}</Why>{problem && <span className="why-off field-problem" role="status">{problem}</span>}</form>;
}

/** Runs CLI commands on the device (all or nothing) and keeps what was accepted for the "Equivalent commands" pane. */
export function useRunner(n) {
  const [log, setLog] = useState([]), [error, setError] = useState(""), [note, setNote] = useState(""), [hint, setHint] = useState("");   // hint: what a form says about what was typed
  const run = (...commands) => {
    const r = configureDevice(n.name, commands.flat());
    if (!r.error) setLog(old => [...old, ...r.sent.filter(l => !["enable", "configure terminal", "end"].includes(l)).map(maskSecrets)]);
    setError(r.error); setNote(r.note || "");
    return !r.error;
  };
  const clear = () => { setError(""); setNote(""); setHint(""); };
  return {run, log, error, setError, note, hint, setHint, clear};
}
export function CommandLog({log}) {
  return <div className="dw-log"><h3>Equivalent commands</h3><pre>{log.join("\n") || "Apply a setting to see its CLI commands."}</pre></div>;
}

const VLAN = /^\d{1,4}$/, vlanOk = v => VLAN.test(v) && +v >= 1 && +v <= 4094;

// A computer may autoconfigure and keep a typed address: take away only the typed one.
const noAddress6 = (n, port) => "no ipv6 address" + (n.slaac?.includes(port) && n.ifaces6?.[port] ? " " + n.ifaces6[port] : "");

/** Switch port: mode, VLANs and the native VLAN, sent together (the CLI path is atomic: both changes or neither). */
function SwitchPort({n, p, run, hint: msg, setHint: setMsg}) {
  const v = n.vlans?.[p.name], [mode, setMode] = useState(v?.trunk ? "Trunk" : "Access");
  const [access, setAccess] = useState(String(v?.access ?? 1)), [allowed, setAllowed] = useState(v?.trunk === "all" ? "all" : v?.trunk?.join(",") ?? ""), [native, setNative] = useState(v?.native ? String(v.native) : "");
  const submit = e => {
    e.preventDefault(); setMsg("");
    if (mode === "Access") {
      if (!vlanOk(access)) return setMsg("Access VLAN is a number from 1 to 4094.");
      return run(`interface ${p.name}`, "switchport mode access", `switchport access vlan ${access}`);
    }
    if (native && !vlanOk(native)) return setMsg("Native VLAN is a number from 1 to 4094.");
    if (!allowed.trim()) return setMsg("List the allowed VLANs, like 10,20 (or all).");
    run(`interface ${p.name}`, "switchport mode trunk", `switchport trunk allowed vlan ${allowed.replace(/\s+/g, "")}`, native ? `switchport trunk native vlan ${native}` : (v?.native ? "no switchport trunk native vlan" : []));
  };
  return <form className="dw-form switch-port" onSubmit={submit}>
    <label>Port mode<select value={mode} onChange={e => setMode(e.target.value)}><option>Access</option><option>Trunk</option></select></label>
    {mode === "Access" ? <label>Access VLAN<input name="access" value={access} onChange={e => setAccess(e.target.value)} /></label> : <>
      <label>Allowed VLANs<input name="allowed" value={allowed} onChange={e => setAllowed(e.target.value)} placeholder="10,20" spellCheck={false}/></label>
      <label>Native VLAN (untagged)<input name="native" value={native} onChange={e => setNative(e.target.value)} placeholder="1 (default)"/></label></>}
    <button>Apply</button>{msg && <Why>{msg}</Why>}
    <p className="dw-note">The mode and VLAN settings are applied together: if the switch refuses one, none of them change.</p></form>;
}

/** The interface's further IPv4 addresses, each with Remove, and a field to add one. */
function Further({n, port, change, hint: msg, setHint: setMsg}) {
  const list = furtherOf(n, port), first = n.ifaces?.[port];
  const send = (text, remove) => { const r = furtherCommand(text, remove); setMsg(r.problem || ""); if (!r.problem) change(r.command); };
  if (!list.length && !/^\d/.test(first || "")) return null;
  return <>
    {!!list.length && <table className="dw-table"><thead><tr><th>Further address</th><th/></tr></thead>
      <tbody>{list.map(a => <tr key={a}><td><code>{a}</code></td><td><button type="button" onClick={() => send(a, true)}>Remove</button></td></tr>)}</tbody></table>}
    {!first && <p className="dw-note">These are used once the interface has its first address.</p>}
    <Field key={list.join()} label="Add another IPv4 address / prefix" name="further" placeholder="10.0.1.1/24" action="Add" apply={v => send(v)} problem={msg}/></>;
}

function Interface({n, p, run, hint, setHint}) {
  const shutdown = n.kind === "switch" ? (n.blocked?.includes(p.name) || (n.shutdown || []).includes(p.name)) : p.state === "admin" || (n.shutdown || []).includes(p.name);
  const isSvi = n.kind === "switch" && p.name in (n.ifaces || {}), switched = n.kind === "switch" && !isSvi;
  const change = (...commands) => run("interface " + p.name, ...commands);
  const noPeer = !p.peer && n.kind !== "switch" && !p.name.includes(".") && !/^(Dialer|Loopback)/.test(p.name);
  const shutOff = p.state === "cut" ? "This cable is unplugged (a physical fault). Replug it on the Physical tab first; shutdown is a separate setting." : p.name.includes(".") ? "A subinterface follows its parent port: shut the parent port down instead." : noPeer ? "Plug a cable into this interface first: with no cable there is nothing to shut down." : "";
  return <>
    {Object.values(n.monitor || {}).some(s => s.destination === p.name) && <p>Monitor destination. Incoming traffic is discarded.</p>}
    {switched ? <><SwitchPort key={"vlan" + p.name + JSON.stringify(n.vlans?.[p.name])} n={n} p={p} run={run} hint={hint} setHint={setHint}/>
      {!n.vlans?.[p.name]?.trunk && !Object.values(n.channels || {}).some(c => c.ports.includes(p.name)) && !/^Po\d+$/.test(p.name) && <PortAuth key={"auth" + p.name + JSON.stringify(n.dot1x?.ports?.[p.name])} n={n} port={p.name} run={run}/>}
      {!isLayer2(n) && <Field label="Routed port: IPv4 address / prefix" placeholder="10.0.0.1/30" action="Make routed" apply={v => v && change("no switchport", "ip address " + v)}/>}</> : <>
      <Field label="IPv4 address / prefix" value={n.ifaces?.[p.name]} placeholder="10.0.0.1/24, or dhcp" apply={v => change(v ? "ip address " + v : withoutAddress(n, p.name))}/>
      {takesFurther(n, p.name) && <Further key={p.name} n={n} port={p.name} change={change} hint={hint} setHint={setHint}/>}
      {n.kind !== "switch" || /^Loopback/.test(p.name) ? <Field label="IPv6 address / prefix" value={n.ifaces6?.[p.name]} placeholder="2001:db8:1::1/64" action="Apply IPv6" apply={v => change(v ? "ipv6 address " + v : noAddress6(n, p.name))}
        extra={n.ifaces6?.[p.name] ? <button type="button" onClick={() => change(noAddress6(n, p.name))}>Remove</button> : null}/>
        : <p className="dw-note">IPv6 addresses cannot be set on a switch's interfaces here.</p>}
      {n.kind === "switch" && !/^(vlan|Loopback)\d+$/.test(p.name) && <div className="dw-setting"><span>Routed port</span><button onClick={() => change("switchport")}>Make it a switch port</button></div>}</>}
    {poePorts(n.model).includes(p.name) && <PortPower key={"poe:" + p.name + JSON.stringify(n.poe?.[p.name])} n={n} port={p.name} run={run}/>}
    <div className="dw-setting"><span>Administrative state{shutdown ? " (shut down)" : ""}</span>
      <button disabled={!!shutOff} title={shutOff || undefined} onClick={() => change(shutdown ? "no shutdown" : "shutdown")}>{shutdown ? "Bring up" : "Shut down"}</button></div>
    <Why>{shutOff}</Why></>;
}

/** Create a switch VLAN interface (SVI): `interface vlanN` and its address, together. */
function Svis({n, run}) {
  const svis = Object.entries(n.ifaces || {}).filter(([name]) => !/^Loopback/.test(name)), [msg, setMsg] = useState("");
  return <>
    <p className="dw-note">{isLayer2(n) ? "This switch does not route. A VLAN interface gives the switch itself an address, so you can manage it over the network."
      : "A multilayer switch routes between VLANs through VLAN interfaces (SVIs): one per VLAN, holding the gateway address of that VLAN."}</p>
    {svis.length ? <table className="dw-table"><thead><tr><th>Interface</th><th>Address</th></tr></thead><tbody>{svis.map(([name, ip]) => <tr key={name}><td><code>{name}</code></td><td>{addressText(n, name, ip)}</td></tr>)}</tbody></table> : <p>No VLAN interfaces yet.</p>}
    <h4 className="dw-sub">New VLAN interface</h4>
    <form className="dw-form row" onSubmit={e => { e.preventDefault(); const f = e.currentTarget.elements; setMsg("");
      if (!vlanOk(f.vlan.value.trim())) return setMsg("VLAN id is a number from 1 to 4094.");
      if (!f.addr.value.trim()) return setMsg("Give it an address with its prefix, like 10.0.40.1/24.");
      run(`interface vlan${+f.vlan.value.trim()}`, `ip address ${f.addr.value.trim()}`); }}>
      <label>VLAN id<input name="vlan" size="6" placeholder="40"/></label><label>IPv4 address / prefix<input name="addr" placeholder="10.0.40.1/24" spellCheck={false}/></label><button>Create</button><Why>{msg}</Why></form></>;
}

/** Create a router subinterface for a VLAN: `interface PORT.VLAN` and its address, together. */
function Subinterfaces({n, ports, run}) {
  const parents = ports.filter(p => !p.name.includes(".") && p.media !== "serial"), subs = Object.entries(n.ifaces || {}).filter(([name]) => name.includes(".")), [msg, setMsg] = useState("");
  return <>
    <p className="dw-note">A subinterface carries one VLAN of a trunk (router on a stick). Its name is the port, a dot and the VLAN id; the switch port it connects to must be a trunk carrying that VLAN.</p>
    {subs.length ? <table className="dw-table"><thead><tr><th>Subinterface</th><th>VLAN</th><th>Address</th></tr></thead><tbody>{subs.map(([name, ip]) => <tr key={name}><td><code>{name}</code></td><td>{name.split(".").pop()}</td><td>{addressText(n, name, ip)}</td></tr>)}</tbody></table> : <p>No subinterfaces yet.</p>}
    <h4 className="dw-sub">New subinterface</h4>
    {parents.length ? <form className="dw-form row" onSubmit={e => { e.preventDefault(); const f = e.currentTarget.elements; setMsg("");
      if (!vlanOk(f.vlan.value.trim())) return setMsg("VLAN id is a number from 1 to 4094.");
      if (!f.addr.value.trim()) return setMsg("Give it an address with its prefix, like 10.0.10.1/24.");
      run(`interface ${f.parent.value}.${+f.vlan.value.trim()}`, `ip address ${f.addr.value.trim()}`); }}>
      <label>Port<select name="parent">{parents.map(p => <option key={p.name}>{p.name}</option>)}</select></label>
      <label>VLAN id<input name="vlan" size="6" placeholder="10"/></label><label>IPv4 address / prefix<input name="addr" placeholder="10.0.10.1/24" spellCheck={false}/></label><button>Create</button><Why>{msg}</Why></form>
      : <Why>This router has no Ethernet port yet: add a cable to one first.</Why>}</>;
}

function Routes6({n, run}) {
  const [exit, setExit] = useState("");
  const direct = MODELS[n.model]?.serialIPv6 && exit.startsWith("Serial");
  const routes = [...(n.gw6 ? [["::/0", n.gw6]] : []), ...(n.routes6 || [])];
  return <>
    <h4>IPv6 static routes</h4>
    <p className="dw-note">For a link-local next hop, select the interface that faces the neighbor. Lower distances win for the same prefix.</p>
    {!!routes.length && <table className="dw-table"><thead><tr><th>Destination</th><th>Next hop</th><th>Exit</th><th>Distance</th><th/></tr></thead>
      <tbody>{routes.map(row => <tr key={route6Command(row)}>
        <td>{row[0]}</td><td>{row[1] ?? "Direct"}</td><td>{row[3] || "Automatic"}</td><td>{row[2] ?? 1}</td>
        <td><button onClick={() => run(route6Command(row, true))}>Remove</button></td>
      </tr>)}</tbody></table>}
    <form className="dw-form row" onSubmit={e => {
      e.preventDefault();
      const f = e.currentTarget.elements;
      run(route6Command([f.prefix.value.trim(), f.hop.value.trim(), f.distance.value, f.exit.value]));
    }}>
      <label>IPv6 destination<input required name="prefix" placeholder="::/0" spellCheck={false}/></label>
      <label>IPv6 gateway<input required={!direct} name="hop" placeholder={direct ? "Optional" : "fe80::1"} spellCheck={false}/></label>
      <label>Exit interface<select name="exit" onChange={e => setExit(e.target.value)}><option value="">Automatic</option>
        {Object.keys(n.ifaces6 || {}).map(p => <option key={p}>{p}</option>)}</select></label>
      <label>IPv6 distance<input name="distance" type="number" min="1" max="254" placeholder="1"/></label>
      <button>Add IPv6 route</button>
    </form>
  </>;
}

/** The gateway a layer 2 switch uses for its own traffic. An older project may hold it as a default route. */
function Gateway({n, run}) {
  const gateway = n.gw || (n.routes || []).find(r => r[0] === "0.0.0.0/0")?.[1] || "", off = gateway || Object.keys(n.ifaces || {}).length ? "" : "Give a VLAN interface an address first: the gateway must be in the same network.";
  return off ? <p>{off}</p> : <Field label="IPv4 address" value={gateway} placeholder="10.0.0.1" apply={v => run(v ? `ip default-gateway ${v}` : "no ip default-gateway")}/>;
}

/** Static routes with their administrative distance; on a switch they point out of its VLAN interfaces. */
function Routes({n, run}) {
  const routes = [...(n.gw ? [["0.0.0.0/0", n.gw]] : []), ...(n.routes || [])], [msg, setMsg] = useState("");
  const off = n.kind === "switch" && !Object.keys(n.ifaces || {}).length ? "Give a VLAN interface or a routed port an address first: a next hop must sit on one of their subnets." : "";
  return <>
    {n.kind === "switch" && <p className="dw-note">Static routes on a multilayer switch. A lower administrative distance wins; 1 is the default for a static route, a higher number makes a backup (floating) route.</p>}
    {routes.length ? <table className="dw-table"><thead><tr><th>Destination</th><th>Next hop</th><th>Distance</th><th/></tr></thead><tbody>{routes.map(([dst, via, distance]) => <tr key={dst + via + (distance ?? "")}>
      <td><code>{dst}</code></td><td><code>{via}</code></td><td>{distance ?? 1}</td>
      <td><button onClick={() => run(`no ip route ${dst} ${via}${distance !== undefined ? " " + distance : ""}`)}>Remove</button></td></tr>)}</tbody></table> : <p>No static routes.</p>}
    <form className="dw-form row" onSubmit={e => { e.preventDefault(); if (off) return; const f = e.currentTarget.elements, d = f.distance.value.trim(); setMsg("");
      if (d && !(/^\d+$/.test(d) && +d >= 1 && +d <= 255)) return setMsg("Distance is a whole number from 1 to 255.");
      run(`ip route ${f.prefix.value.trim()} ${f.hop.value.trim()}${d ? " " + d : ""}`); }}>
      <label>Destination prefix<input required name="prefix" placeholder="10.2.0.0/24" disabled={!!off} spellCheck={false}/></label>
      <label>Next hop<input required name="hop" placeholder="10.0.0.2" disabled={!!off} spellCheck={false}/></label>
      <label>Distance (optional)<input name="distance" size="8" placeholder="1" disabled={!!off}/></label>
      <button disabled={!!off} title={off || undefined}>Add</button><Why>{off || msg}</Why></form>
    <Routes6 n={n} run={run}/></>;
}

/** RIP / OSPF per interface. A `network` statement may name the interface or a prefix covering it: say which, and remove that one. */
function Protocols({n, p, run}) {
  const hasIp = /^\d/.test(n.ifaces?.[p.name] || "");
  return ["rip", "ospf"].map(proto => {
    const s = protocolOn(n, proto, p.name), name = proto.toUpperCase();
    const off = !s.on && !hasIp ? `${p.name} has no static IPv4 address: give it one first.` : "";
    const enable = () => run("router " + proto, proto === "ospf" ? `network interface ${p.name}` : `network ${p.name}`);
    const disable = () => run("router " + proto, s.how === "prefix" ? `no network ${s.entry}` : proto === "ospf" ? `no network interface ${p.name}` : `no network ${p.name}`);
    return <div className="dw-setting" key={proto}><span><strong>{name}</strong> {s.on ? <>running{s.how === "prefix" ? <> through <code>network {s.entry}</code></> : " on this interface"}</> : "not running here"}</span>
      <button disabled={!!off} title={off || (s.how === "prefix" ? `Removes the statement network ${s.entry}, which also covers every other interface inside that prefix` : undefined)} onClick={s.on ? disable : enable}>{s.on ? (s.how === "prefix" ? `Remove network ${s.entry}` : "Remove") : "Enable"} on {p.name}</button><Why>{off}</Why></div>;
  });
}

export default function Config({n, ports}) {
  const [section, choose] = useState("Device"), [iface, select] = useState("");
  const {run, log, error, setError, note, hint, setHint, clear} = useRunner(n);
  const pick = e => { select(e.target.value); clear(); };
  const p = ports.find(p => p.name === iface) || ports[0];
  // routing protocols run on a switch's VLAN interfaces and routed ports
  const routed = n.kind === "switch" ? Object.keys(n.ifaces || {}).map(name => ({name})) : ports, q = routed.find(i => i.name === iface) || routed[0];
  const loops = Object.keys(n.ifaces || {}).filter(name => /^Loopback\d+$/.test(name));
  const sections = ["Device", "Interfaces", ...(n.kind === "router" || n.kind === "switch" && !isLayer2(n) ? ["Loopbacks"] : []), ...(n.kind === "switch" ? ["VLAN interfaces", ...(isLayer2(n) ? ["Default gateway"] : ["Static routes", "Routing protocols"])] : []), ...(n.kind === "router" ? ["Subinterfaces", "Static routes", "Routing protocols"] : [])];
  return <><div className="dw-layout"><aside>{sections.map(s => <button key={s} aria-pressed={s === section} onClick={() => { choose(s); clear(); }}>{s}</button>)}</aside>
    <div className="dw-content" onSubmitCapture={clear}><h3>{section}</h3>
      {layer2Warning(n, getState().spec) && <p className="dw-note">{layer2Warning(n, getState().spec)}</p>}
      {section === "Device" && <><Field label="Hostname" value={n.name} apply={v => run("hostname " + v)}/>{n.kind === "switch" && <SwitchAuth n={n} run={run}/>}</>}
      {section === "Interfaces" && (p ? <><label>Interface<select value={p.name} onChange={pick}>{ports.map(i => <option key={i.name}>{i.name}</option>)}</select></label>
        <Interface key={p.name} n={n} p={p} run={run} hint={hint} setHint={setHint}/></> : <p>No interfaces configured.</p>)}
      {section === "Routing protocols" && (q ? <><label>Interface<select value={q.name} onChange={pick}>{routed.map(i => <option key={i.name}>{i.name}</option>)}</select></label>
        <Protocols n={n} p={q} run={run}/></> : <p>{n.kind === "switch" ? "Give a VLAN interface or a routed port an address first." : "No interfaces configured."}</p>)}
      {section === "Loopbacks" && <>
        <p>A loopback stays up without a cable. Use its address to reach this device through any working route.</p>
        <Field label="Loopback number" placeholder="0" action="Add loopback" apply={v => /^\d+$/.test(v) ? run("interface loopback " + v) : setError("Enter a whole number.")}/>
        {loops.map(name => <section key={name}><h4>{name}</h4>
          <Interface n={n} p={{name}} run={run} hint={hint} setHint={setHint}/>
          <button onClick={() => run("no interface " + name)}>Delete {name}</button>
        </section>)}
      </>}
      {section === "VLAN interfaces" && <Svis n={n} run={run}/>}
      {section === "Subinterfaces" && <Subinterfaces n={n} ports={ports} run={run}/>}
      {section === "Default gateway" && <Gateway n={n} run={run}/>}
      {section === "Static routes" && <Routes n={n} run={run}/>}
      {error && <pre role="alert">{error}</pre>}
      {note && <p className="dw-note" role="status">{note}</p>}</div></div>
    <CommandLog log={log}/></>;
}
