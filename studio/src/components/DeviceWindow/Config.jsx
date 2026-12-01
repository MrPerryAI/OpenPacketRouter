import {useState} from "react";
import {configureDevice} from "../../store.js";

export function Field({label, value="", apply, placeholder, action="Apply"}) {
  return <form className="dw-form" onSubmit={e => {e.preventDefault(); apply(e.currentTarget.elements.value.value.trim());}}>
    <label>{label}<input name="value" key={value} defaultValue={value} placeholder={placeholder} spellCheck={false}/></label><button>{action}</button></form>;
}
function Interface({n, p, run}) {
  const [mode,setMode]=useState(n.vlans?.[p.name]?.trunk ? "Trunk" : "Access");
  const change = (...commands) => run("interface "+p.name,...commands);
  const shutdown=n.kind==="switch" ? n.blocked?.includes(p.name) : p.state==="cut";
  const switched = n.kind==="switch" && !(p.name in (n.ifaces || {}));
  return <>{switched ? <>
    <label>Port mode<select value={mode} onChange={e=>setMode(e.target.value)}><option>Access</option><option>Trunk</option></select></label>
    <Field label={mode==="Access"?"Access VLAN":"Allowed VLANs"} value={mode==="Access" ? n.vlans?.[p.name]?.access ?? 1 : n.vlans?.[p.name]?.trunk?.join(",") || ""} apply={v=>change("switchport mode "+mode.toLowerCase(), mode==="Access" ? "switchport access vlan "+v : "switchport trunk allowed vlan "+v)}/>
  </> : <Field label="IPv4 address / prefix" value={n.ifaces?.[p.name]} apply={v=>change("ip address "+v)}/>}
    <div className="dw-setting"><span>Administrative state</span><button disabled={!p.peer && n.kind!=="switch"} onClick={()=>change(shutdown?"no shutdown":"shutdown")}>{shutdown?"Bring up":"Shut down"}</button></div></>;
}
function Routes({n,run}) {
  const routes=[...(n.gw?[["0.0.0.0/0",n.gw]]:[]),...(n.routes || [])];
  return <>{routes.map(([dst,via])=><div className="dw-setting" key={dst+via}><code>{dst} via {via}</code><button onClick={()=>run('no ip route '+dst+' '+via)}>Remove</button></div>)}
    <form className="dw-form" onSubmit={e=>{e.preventDefault();const f=e.currentTarget.elements;run('ip route '+f.prefix.value+' '+f.hop.value);}}>
      <label>Destination prefix<input required name="prefix" placeholder="10.2.0.0/24"/></label><label>Next hop<input required name="hop" placeholder="10.0.0.2"/></label><button>Add</button></form></>;
}
export default function Config({n,ports}) {
  const [section,choose]=useState("Device"), [iface,select]=useState(""), [log,setLog]=useState([]), [error,setError]=useState("");
  const p=ports.find(p=>p.name===iface)||ports[0];
  const run=(...commands)=>{const r=configureDevice(n.name,commands);setLog(old=>[...old,...r.sent]);setError(r.error);};
  const sections=["Device","Interfaces",...(n.kind==="router"?["Static routes","Routing protocols"]:[])];
  return <><div className="dw-layout"><aside>{sections.map(s=><button key={s} aria-pressed={s===section} onClick={()=>{choose(s);setError("");}}>{s}</button>)}</aside>
    <div className="dw-content"><h3>{section}</h3>
    {section==="Device" && <Field label="Hostname" value={n.name} apply={v=>run("hostname "+v)}/>}
    {["Interfaces","Routing protocols"].includes(section) && (p ? <><label>Interface<select value={p.name} onChange={e=>select(e.target.value)}>{ports.map(i=><option key={i.name}>{i.name}</option>)}</select></label>
      {section==="Interfaces" ? <Interface key={p.name} n={n} p={p} run={run}/> : ["rip","ospf"].map(proto=>{
        const on=n[proto]?.networks.some(x=>(x.network||x)===p.name);
        return <div className="dw-setting" key={proto}><strong>{proto.toUpperCase()}</strong><button onClick={()=>run('router '+proto,(on?'no ':'')+'network '+(proto==="ospf"?'interface ':'')+p.name)}>{on?"Remove":"Enable"} on {p.name}</button></div>;
      })}</> : <p>No interfaces configured.</p>)}
    {section==="Static routes" && <Routes n={n} run={run}/>}
    {error && <pre role="alert">{error}</pre>}</div></div>
    <div className="dw-log"><h3>Equivalent commands</h3><pre>{log.join("\n") || "Apply a setting to see its CLI commands."}</pre></div></>;
}
