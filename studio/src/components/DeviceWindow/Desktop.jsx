import {useEffect, useRef, useState} from "react";
import {consoleEnter, consoleComplete, consoleHelp, consoleHistory, windowConsole, deviceCli, runDeviceAction, getState, edit} from "../../store.js";
import {setAddress,setGateway} from "../../editor.js";
import {httpResponse} from "../../../../engine/src/tcp.js";

function desktopCommand(name,line) {
  const command=line.trim().toLowerCase();
  const aliases={"ipconfig":"show ip interface brief","arp -a":"show arp"};
  const cmd=aliases[command] || (/^(ping|tracert|traceroute)\s+\S+$/.test(command) && command.replace(/^tracert\s/,"traceroute "));
  if (!cmd) return "Commands: ping <ip>, traceroute <ip>, tracert <ip>, ipconfig, arp -a";
  const session = deviceCli(name);
  try { return session.authenticating ? "Sign in through the device console first." : session.exec(cmd).output; } finally { session.close(); }
}
export function Terminal({n,cli=false,label}) {
  const [value,setValue]=useState(""),[history,setHistory]=useState("");
  const c=cli ? windowConsole(n.name) : null, output=c?c.log:history, out=useRef(null);
  useEffect(()=>{out.current.scrollTop=out.current.scrollHeight;},[output]);
  const issue=()=>{if(cli) consoleEnter(value,n.name); else {const output=desktopCommand(n.name,value);setHistory(old=>old+n.name+"> "+value+"\n"+output+"\n\n");}setValue("");};
  return <div className="dw-terminal"><header>{label||(cli?"Device CLI":"Command Prompt")}<span>{n.name}</span></header>
    <pre ref={out}>{output || "ping <ip>   traceroute <ip>   ipconfig   arp -a"}</pre>
    <form onSubmit={e=>{e.preventDefault();issue();}}><b>{cli?c.cli.prompt():n.name+">"}</b><input type={c?.cli.hiddenInput ? "password" : "text"} readOnly={!!(c?.cli.closed || c?.lookupTimer)} placeholder={c?.cli.closed ? "Press Enter to start a session" : undefined} autoComplete="off" spellCheck={false} aria-label={cli?"CLI command":"Prompt command"} value={value} onChange={e=>setValue(e.target.value)} onKeyDown={e=>{
      if(!cli || c.cli.authenticating || c.cli.closed || c.lookupTimer) return;
      if(e.key==="Tab"){e.preventDefault();setValue(consoleComplete(value,n.name));}
      if(e.key==="?"){e.preventDefault();consoleHelp(value,n.name);}
      if(["ArrowUp","ArrowDown"].includes(e.key)){e.preventDefault();setValue(consoleHistory(e.key==="ArrowUp"?-1:1,n.name));}
      if(e.ctrlKey && e.key==="z"){e.preventDefault();consoleEnter("end",n.name);setValue("");}
    }}/></form></div>;
}
function IpConfig({n,S,iface}) {
  const value=n.ifaces[iface],[mode,setMode]=useState(value==="dhcp"?"DHCP":"Static"),[message,setMessage]=useState("");
  return <form onSubmit={e=>{e.preventDefault();const f=e.currentTarget.elements;
    const spec=setAddress(S.spec,n.name,iface,mode==="DHCP"?"dhcp":f.addr.value.trim());
    const ok=edit(setGateway(spec,n.name,f.gateway.value),S.actions,true);
    setMessage(ok?"Settings applied.":getState().errors.join("\n"));
  }}><label>Address assignment<select value={mode} onChange={e=>setMode(e.target.value)}><option>Static</option><option>DHCP</option></select></label>
    <label>IPv4 address / prefix<input required disabled={mode==="DHCP"} name="addr" defaultValue={value==="dhcp"?"":value}/></label>
    <label>Default gateway<input name="gateway" defaultValue={n.gw||""}/></label>
    <button className="dw-primary">Apply settings</button><p role="status">{message}</p></form>;
}
function Browser({n}) {
  const [result,show]=useState(null);
  const go=e=>{e.preventDefault();
    const url=/^http:\/\/(\d{1,3}(?:\.\d{1,3}){3})(\/[^\s#]*)?$/.exec(e.currentTarget.elements.address.value.trim());
    if(!url || url[1].split(".").some(x=>+x>255)) return show({error:"Enter an HTTP URL with an IPv4 address."});
    const path=url[2]||"/";
    try {
      const r=runDeviceAction(n.name,{do:"tcp",dst:url[1],port:80,http:path});
      if(!r.ok || !r.status) return show({error:r.error || "No HTTP response received."});
      // The result carries status and length. Identify the responding server on the wire before reading its served page.
      const S=getState(), action=S.sim.actions.length-1;
      const response=S.sim.steps.find(s=>s.action===action && s.desc.includes("(HTTP/1.") && S.spec.nodes.some(d=>d.name===s.from && d.services?.tcp?.[80]==="http"));
      const server=S.spec.nodes.find(d=>d.name===response?.from);
      const raw=server && httpResponse(server.services.http,path);
      const body=raw?.slice(raw.indexOf("\r\n\r\n")+4);
      show({status:r.status,body:body?.length===r.bytes ? body : "Page text unavailable in this capture."});
    } catch(err){show({error:err.message});}
  };
  return <><form className="dw-form" onSubmit={go}><label>Address<input name="address" placeholder="http://10.0.0.2/" required/></label><button>Fetch</button></form>
    {result && <div className="dw-page">{result.error || <><strong>HTTP {result.status}</strong><pre>{result.body}</pre></>}</div>}</>;
}
export default function Desktop({n,S}) {
  const [tool,select]=useState("IP Configuration"),[choice,choose]=useState("");
  const names=Object.keys(n.ifaces||{}), iface=names.includes(choice)?choice:names[0];
  const http=S.spec.nodes.some(d=>d.services?.tcp?.[80]==="http");
  const consoleTo=(S.spec.consoles||[]).find(c=>c[0]===n.name)?.[1], target=consoleTo&&S.spec.nodes.find(d=>d.name===consoleTo);
  const off=t=>t==="Web Browser"&&!http?"This lab has no HTTP listener on port 80":t==="Terminal"&&!target?"Connect a console cable from this device to a router or switch to use the Terminal":undefined;
  return <div className="dw-layout"><aside>{["IP Configuration","Command Prompt","Web Browser","Terminal"].map(t=><button key={t} data-tool={t} aria-disabled={off(t)?true:undefined} title={off(t)||(t==="Terminal"?`Open ${consoleTo}'s command line over the console cable`:undefined)} aria-pressed={t===tool} onClick={()=>{if(!off(t))select(t);}}>{t}</button>)}</aside>
    <div className="dw-content"><div hidden={tool!=="IP Configuration"}><h3>IP Configuration</h3>{iface ? <><label>Interface<select value={iface} onChange={e=>choose(e.target.value)}>{names.map(i=><option key={i}>{i}</option>)}</select></label><IpConfig key={[iface,n.ifaces[iface],n.gw].join("/")} n={n} S={S} iface={iface}/></> : <p>No interfaces configured.</p>}</div>
    <div hidden={tool!=="Command Prompt"}><Terminal n={n}/></div>
    {tool==="Terminal"&&target&&<div><h3>Terminal</h3><Terminal key={target.name} n={target} cli label={`Console cable to ${target.name}`}/></div>}
    <div hidden={tool!=="Web Browser"}><h3>Web Browser</h3>{http && <Browser n={n}/>}</div></div></div>;
}
