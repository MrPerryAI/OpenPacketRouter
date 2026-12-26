// The IPv6 half of a router's DHCP page: pools, what each interface does with DHCPv6, and relay.
import {useState} from "react";
import {keptChoice, pool6Commands, relay6Commands, serveCommands} from "../../dhcp6-forms.js";
import {Why} from "./Config.jsx";

const EMPTY = {name: "", prefix: "", dns: "", domain: ""};

export default function Dhcp6({sv, run, setError}) {
  const [draft, setDraft] = useState(EMPTY), [was, setWas] = useState(null), [msg, setMsg] = useState("");
  const set = k => e => setDraft({...draft, [k]: e.target.value});
  const edit = p => { setError(""); setMsg(""); setWas(p); setDraft({name: p.name, prefix: p.prefix || "", dns: p.dns || "", domain: p.domain || ""}); };
  const submit = e => {
    e.preventDefault(); setMsg("");
    const r = pool6Commands(draft, sv.pools, was, sv.ports);
    if (r.problem) return setMsg(r.problem);
    if (run(...r.commands)) { setDraft(EMPTY); setWas(null); }
  };
  const field = (key, label, placeholder, size) => <label>{label}<input name={key} value={draft[key]} onChange={set(key)} placeholder={placeholder} size={size} spellCheck={false}/></label>;
  return <>
    {!sv.routing && <div className="dw-setting"><span>IPv6 routing: <strong>off</strong></span><button onClick={() => run("ipv6 unicast-routing")}>Turn on</button></div>}
    {sv.pools.length ? <div className="dw-table-scroll"><table className="dw-table dhcp6-table" aria-label="DHCPv6 pools"><thead><tr><th>Pool</th><th>Address prefix</th><th>DNS server</th><th>Domain</th><th/></tr></thead><tbody>{sv.pools.map(p => <tr key={p.name} data-pool6={p.name}>
      <td data-label="Pool"><code>{p.name}</code></td><td data-label="Address prefix">{p.prefix || "none (settings only)"}</td><td data-label="DNS server">{p.dns || "none"}</td><td data-label="Domain">{p.domain || "none"}</td>
      <td><button aria-label={`Edit pool ${p.name}`} onClick={() => edit(p)}>Edit</button> <button aria-label={`Delete pool ${p.name}`} onClick={() => { if (run(`no ipv6 dhcp pool ${p.name}`) && was?.name === p.name) { setDraft(EMPTY); setWas(null); } }}>Delete</button></td></tr>)}</tbody></table></div> : <p>No DHCPv6 pools yet.</p>}
    <h4 className="dw-sub">Add or change a pool</h4>
    <form className="dw-form row pool" onSubmit={submit} aria-label="DHCPv6 pool">
      {field("name", "Pool name", "LAN", 10)}
      {field("prefix", "Address prefix", "2001:db8:1::/64", 18)}
      {field("dns", "DNS server", "2001:db8::53", 16)}
      {field("domain", "Domain name", "school.lan", 14)}
      <button>Save pool</button><Why>{msg}</Why></form>
    <Ports sv={sv} run={run}/>
    <Relay sv={sv} run={run}/></>;
}

const says = (serves, pools) => !serves ? "none"
  : serves.mode === "pool" ? `pool ${serves.pool}${pools.some(p => p.name === serves.pool) ? "" : " (no such pool)"}`
  : serves.mode === "relay" ? `relays to ${serves.destination}${serves.out ? ` through ${serves.out}` : ""}`
  : serves.mode === "address" ? `addresses ${serves.start} - ${serves.end}, DNS ${serves.dns}` : `settings only, DNS ${serves.dns}`;
// ports with an IPv6 address come first: they are the ones a pool is normally served on
const ordered = ports => [...ports].sort((a, b) => !!b.address - !!a.address);

/** Which pool an interface serves, and the two router advertisement flags that make a client ask for it. */
function Ports({sv, run}) {
  const ports = ordered(sv.ports), [name, setName] = useState(ports[0]?.name), [changed, setChanged] = useState(null);
  const port = ports.find(p => p.name === name) || ports[0];
  if (!port) return null;
  const inline = port.serves?.mode === "address" || port.serves?.mode === "information";
  // until something is chosen, the form shows what the interface has now
  const now = {pool: inline ? null : port.serves?.pool || "", managed: port.managed, other: port.other};
  const shown = keptChoice(changed, now, sv.pools);
  const choose = next => setChanged({...shown, ...next});
  const choosePool = value => {
    const pool = value === "keep" ? null : value, found = sv.pools.find(p => p.name === pool);
    if (pool === (port.serves?.pool || "") || !found) return choose({pool, managed: port.managed, other: port.other});
    choose({pool, managed: !!found.prefix, other: !found.prefix || shown.other});   // addresses are asked for with one flag, settings with the other
  };
  const open = p => { setName(p.name); setChanged(null); };
  const rows = ports.filter(p => p.address || p.serves || p.managed || p.other);
  const names = [...new Set([...sv.pools.map(p => p.name), ...(port.serves?.pool ? [port.serves.pool] : [])])];
  return <>
    <h4 className="dw-sub">Interfaces</h4>
    {rows.length ? <div className="dw-table-scroll"><table className="dw-table dhcp6-table" aria-label="DHCPv6 interfaces"><thead><tr><th>Interface</th><th>IPv6 address</th><th>DHCPv6</th><th>Flags</th><th/></tr></thead><tbody>{rows.map(p => <tr key={p.name} data-port6={p.name}>
      <td data-label="Interface"><code>{p.name}</code></td><td data-label="IPv6 address">{p.address || "none"}</td><td data-label="DHCPv6">{says(p.serves, sv.pools)}</td><td data-label="Flags">{[p.managed && "managed", p.other && "other"].filter(Boolean).join(", ") || "none"}</td>
      <td><button aria-label={`Change ${p.name}`} onClick={() => open(p)}>Change</button>{p.serves?.mode === "relay" && <> <button aria-label={`Stop relaying on ${p.name}`} onClick={() => run(`interface ${p.name}`, "no ipv6 dhcp relay destination")}>Stop relay</button></>}</td></tr>)}</tbody></table></div>
      : <p>No interface has an IPv6 address yet.</p>}
    <form className="dw-form row dhcp6" aria-label="DHCPv6 on an interface" onSubmit={e => { e.preventDefault(); if (run(...serveCommands({iface: port.name, ...shown}, port))) setChanged(null); }}>
      <label>Interface<select name="iface" value={port.name} onChange={e => open({name: e.target.value})}>{ports.map(p => <option key={p.name}>{p.name}</option>)}</select></label>
      <label>Serves pool<select name="pool" value={shown.pool ?? "keep"} onChange={e => choosePool(e.target.value)}>
        {inline && <option value="keep">as typed in the CLI</option>}<option value="">none</option>{names.map(n => <option key={n}>{n}</option>)}</select></label>
      <label className="dw-check"><input type="checkbox" name="managed" checked={shown.managed} onChange={e => choose({managed: e.target.checked})}/> Managed flag (addresses)</label>
      <label className="dw-check"><input type="checkbox" name="other" checked={shown.other} onChange={e => choose({other: e.target.checked})}/> Other flag (DNS and domain)</label>
      <button>Apply</button></form></>;
}

function Relay({sv, run}) {
  const ports = ordered(sv.ports), [msg, setMsg] = useState("");
  if (!ports.length) return null;
  const submit = e => {
    e.preventDefault(); setMsg("");
    const f = e.currentTarget.elements, r = relay6Commands({iface: f.iface.value, server: f.server.value, out: f.out.value});
    if (r.problem) return setMsg(r.problem);
    if (run(...r.commands)) e.currentTarget.reset();
  };
  return <>
    <h4 className="dw-sub">DHCPv6 relay</h4>
    <form className="dw-form row dhcp6" aria-label="DHCPv6 relay" onSubmit={submit}>
      <label>Clients' interface<select name="iface">{ports.map(p => <option key={p.name}>{p.name}</option>)}</select></label>
      <label>DHCPv6 server address<input name="server" size="18" placeholder="2001:db8:12::1" spellCheck={false}/></label>
      <label>Server reached through<select name="out"><option value="">by the routing table</option>{ports.map(p => <option key={p.name}>{p.name}</option>)}</select></label>
      <button>Add relay</button><Why>{msg}</Why></form></>;
}
