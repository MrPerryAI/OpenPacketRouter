import {Email, FtpClient, PortScanner} from "./ApplicationTools.jsx";
import Wireless from "./Wireless.jsx";
import {nodeModelPorts} from "../../../../engine/src/models.js";
import {useEffect, useId, useRef, useState} from "react";
import {pasteCommands, consoleEnter, consoleComplete, consoleHelp, consoleHistory, consolePrompt, windowConsole, runDeviceAction, runCli, cliSupports, cliState, configureDevice} from "../../store.js";
import {ConsoleBanner} from "../Console.jsx";
import {Why} from "./Config.jsx";
import {ipv6Commands, ipv6Problem, ipv6Settings} from "../../ipv6-settings.js";
import {resolveForBrowser} from "../../web-address.js";
import {SupplicantSettings} from "./Dot1x.jsx";

// ---------------------------------------------------------------- the Command Prompt: host commands go to the device's own CLI
// ipconfig, ping, tracert, nslookup and arp are typed as on a PC and answered by the same CLI the CLI tab uses, so both always agree.
const HOST_HELP = "Commands: ipconfig [/all|/renew|/release], ipv6config, netstat [-a], ping <name or ip>, tracert <name or ip>, nslookup <name>, portscan <name or ip> [ports], arp -a, telnet <ip>, ssh -l <user> <ip>, browse <page>, proxy [address], firewall, mosquitto_pub, mosquitto_sub, modbus";
// Typed as they are: the device's own CLI knows them (cli/commands/web.json). `no` removes a setting.
const WEB_COMMANDS = ["browse", "proxy", "firewall", "balancer", "webfilter", "show", "no", "mosquitto_pub", "mosquitto_sub", "modbus"];
const SUPPORT_HINT = "this build's CLI does not have that command yet";

/** Run one Command Prompt line. */
export function promptCommand(name, line) {
  const text = line.trim().replace(/\s+/g, " "), [word, ...rest] = text.split(" "), cmd = word.toLowerCase();
  if (!text) return "";
  if (WEB_COMMANDS.includes(cmd)) return runCli(name, text).output;
  if (cmd === "ipconfig") {
    if (cliSupports(name, "ipconfig")) return runCli(name, text).output;
    if (rest.length) return `ipconfig ${rest.join(" ")}: ${SUPPORT_HINT}. Plain "ipconfig" lists the interfaces.`;
    return runCli(name, "show ip interface brief").output;
  }
  if (cmd === "ipv6config" || cmd === "netstat") return runCli(name, text).output;
  if (cmd === "ping") return rest.length === 1 ? runCli(name, text).output : "Usage: ping <name or ip>";
  if (cmd === "tracert" || cmd === "traceroute") return rest.length === 1 ? runCli(name, "traceroute " + rest[0]).output : "Usage: tracert <name or ip>";
  if (cmd === "nslookup") return cliSupports(name, "nslookup") ? runCli(name, text).output : `nslookup: ${SUPPORT_HINT} (names need the DNS client).`;
  if (cmd === "telnet") return "Usage: telnet <ip>";
  if (cmd === "ssh") return "Usage: ssh -l <user> <ip>  (or ssh <user>@<ip>)";
  if (cmd === "ftp" || cmd === "mail") return runCli(name, text).output;
  if (cmd === "portscan") return rest.length === 1 || rest.length === 2 ? (cliSupports(name, "portscan") ? runCli(name, text).output : `portscan: ${SUPPORT_HINT}.`) : "Usage: portscan <name or ip> [ports]";
  if (cmd === "arp") return runCli(name, "show arp").output;
  return `'${word}' is not a command here. ${HOST_HELP}`;
}

/** A remote login typed at the Command Prompt (`telnet IP`, `ssh -l USER IP`, `ssh USER@IP`) as the line the device CLI takes; null for any other line. */
export function remoteLine(text) {
  const w = text.trim().replace(/\s+/g, " ").split(" "), cmd = w[0]?.toLowerCase();
  if (cmd === "telnet" && w.length === 2) return `telnet ${w[1]}`;
  if (cmd === "ssh" && w.length === 4 && w[1] === "-l") return w.join(" ");
  if (cmd === "ssh" && w.length === 2 && /^[^@\s]+@[^@\s]+$/.test(w[1])) { const [user, addr] = w[1].split("@"); return `ssh -l ${user} ${addr}`; }
  return null;
}

export function Terminal({n, cli: cliProp = false, label}) {
  const [value, setValue] = useState(""), [history, setHistory] = useState(""), [remote, setRemote] = useState(false), cli = cliProp || remote;
  const c = cli ? windowConsole(n.name) : null, output = c ? c.log : history, out = useRef(null);
  const hint = useId();
  const canComplete = c && !c.cli.busy && !c.cli.authenticating && !c.cli.closed && !c.lookupTimer && !c.more;
  const complete = () => setValue(consoleComplete(value, n.name));
  useEffect(() => { out.current.scrollTop = out.current.scrollHeight; }, [output]);
  const localCommand = line => {
    const login = remoteLine(line);
    if (login) {
      windowConsole(n.name);
      consoleEnter(login, n.name);
      setRemote(true);
      return true;
    }
    const reply = promptCommand(n.name, line);
    setHistory(old => old + n.name + "> " + line + "\n" + reply + "\n\n");
    return false;
  };
  const issue = () => {
    if (cli) consoleEnter(value, n.name);
    else localCommand(value);
    setValue("");
  };
  return <div className="dw-terminal"><header>{label || (cli ? (remote ? "Remote session" : "Device CLI") : "Command Prompt")}<span>{n.name}</span>{remote && <button type="button" onClick={() => setRemote(false)}>Back to Command Prompt</button>}</header>
    <pre ref={out}>{cli ? <><ConsoleBanner id={hint} device={n.name} />{output}</> : output || HOST_HELP}</pre>
    <form onSubmit={e => { e.preventDefault(); issue(); }}><b>{cli ? consolePrompt(c) : n.name + ">"}</b><input onPaste={e => pasteCommands(e, setValue, n.name, cli ? null : localCommand)} type={c?.cli.hiddenInput ? "password" : "text"} readOnly={!!(c?.cli.closed || c?.lookupTimer)} placeholder={c?.cli.closed ? "Press Enter to start a session" : undefined} autoComplete="off" spellCheck={false} aria-label={cli ? "CLI command" : "Prompt command"} aria-describedby={cli ? hint : undefined} aria-keyshortcuts={cli ? "Control+Space" : undefined} value={value} onChange={e => setValue(e.target.value)} onKeyDown={e => {
      if (!cli || c.cli.authenticating || c.cli.closed || c.lookupTimer) return;
      if (canComplete && ((e.key === " " && e.ctrlKey) || (e.key === "Tab" && !e.ctrlKey && value.trim())) && !e.altKey && !e.metaKey && !e.shiftKey) {
        e.preventDefault();
        if (e.key !== "Tab" || c.cli.complete(value).options.length === 1) complete();
      }
      if (e.key === "?") { e.preventDefault(); consoleHelp(value, n.name); }
      if (["ArrowUp", "ArrowDown"].includes(e.key)) { e.preventDefault(); setValue(consoleHistory(e.key === "ArrowUp" ? -1 : 1, n.name)); }
      if (e.ctrlKey && e.key === "z") {   // Ctrl-Z: run a complete pending command first, then leave configuration mode (an empty line just leaves)
        e.preventDefault();
        if (value.trim()) consoleEnter(value, n.name);
        const now = windowConsole(n.name).cli;
        if (!now.closed && !now.authenticating && now.mode.startsWith("config")) consoleEnter("end", n.name);
        setValue("");
      }
    }} />
      {cli && <button type="button" className="cli-complete" disabled={!canComplete} onClick={complete}>Complete</button>}
    </form></div>;
}

// ---------------------------------------------------------------- DHCP: ask for a lease, give it back, say what happened

const DNS_COMMANDS = ["ip name-server", "ip dns-server"];   // the CLI command that sets a client's resolver (first one this CLI has)
const dnsCommand = name => DNS_COMMANDS.find(c => cliSupports(name, c, {config: true})) || null;

/** Ask for a lease: the CLI's `ipconfig /renew` when it has one, else the engine's own DHCP exchange as an action. Returns the engine/CLI result text. */
export function renewLease(name) {
  if (cliSupports(name, "ipconfig", {token: "/renew"})) return runCli(name, "ipconfig /renew");
  const r = runDeviceAction(name, {do: "dhcp", src: name});
  return {ok: !!(r && r.ok), output: r && r.ok ? `DHCPACK: ${r.ip} from ${r.server}, lease ${r.lease} s` : `DHCP failed: ${(r && r.error) || "no answer"}`, via: "action"};
}

function DhcpStatus({n, S, iface}) {
  const st = cliState(n.name, S), mine = (st.interfaces || []).find(i => i.name === iface), addr = mine && mine.address;
  const lease = mine && mine.lease, gw = (st.routes || []).find(r => r.prefix === "0.0.0.0/0"), dns = (st.nameServers || []).map(x => x.address);
  const canRelease = cliSupports(n.name, "ipconfig", {token: "/release"});
  const [detail, setDetail] = useState(""), [note, setNote] = useState("");
  const showAll = cliSupports(n.name, "ipconfig", {token: "/all"});
  const reason = `No lease yet (the client is ${lease?.state ?? "idle"}). A dhcp action in the run gets one when you step to it; with none, the client asks by itself once there is a cable and a server. Press Renew to ask now.`;
  return <div className={`dw-status${addr ? "" : " bad"}`} role="status" aria-label="DHCP status" data-dhcp={addr ? "bound" : "none"}>
    <strong>DHCP: {addr ? "address acquired" : "no address"}</strong>
    {addr ? <dl><dt>Address</dt><dd>{addr}</dd><dt>Gateway</dt><dd>{gw ? gw.nextHop : "none given"}</dd><dt>DNS server</dt><dd>{dns.join(", ") || "none given"}</dd>
      {lease && lease.server && <><dt>From</dt><dd>{lease.server}, lease {lease.lease} s{lease.remaining !== null && lease.remaining !== undefined ? `, ${Math.round(lease.remaining)} s left` : ""}</dd></>}</dl> : <p>{reason}</p>}
    <div className="dw-actions"><button type="button" onClick={() => { const r = renewLease(n.name); setNote(r.output); setDetail(""); }}>Renew</button>
      <button type="button" disabled={!canRelease} title={canRelease ? "Give the address back" : `Release needs "ipconfig /release": ${SUPPORT_HINT}`} onClick={() => { setNote(runCli(n.name, "ipconfig /release").output); setDetail(""); }}>Release</button>
      <button type="button" disabled={!showAll} title={showAll ? undefined : `Details need "ipconfig /all": ${SUPPORT_HINT}`} onClick={() => { setNote(""); setDetail(runCli(n.name, "ipconfig /all").output); }}>Details</button></div>
    {!canRelease && <Why>Release is off: {SUPPORT_HINT}.</Why>}
    {note && <pre className="dw-pre">{note}</pre>}{detail && <pre className="dw-pre">{detail}</pre>}</div>;
}

function IpConfig({n, S, iface}) {
  const value = n.ifaces?.[iface], [mode, setMode] = useState(value === "dhcp" ? "DHCP" : "Static"), [message, setMessage] = useState({text: "", bad: false});
  const dnsCmd = dnsCommand(n.name), dnsNow = (cliState(n.name, S).nameServers || []).find(x => x.source === "configured")?.address;
  const submit = e => {
    e.preventDefault(); const f = e.currentTarget.elements, gateway = f.gateway.value.trim(), dns = f.dns ? f.dns.value.trim() : "";
    const cmds = [`interface ${iface}`, mode === "DHCP" ? "ip address dhcp" : `ip address ${f.addr.value.trim()}`, "exit"];
    if (mode === "Static") { if (n.gw && n.gw !== gateway) cmds.push(`no ip route 0.0.0.0/0 ${n.gw}`); if (gateway && n.gw !== gateway) cmds.push(`ip route 0.0.0.0/0 ${gateway}`); }
    if (dns && dnsCmd) cmds.push(`${dnsCmd} ${dns}`);
    const r = configureDevice(n.name, cmds);
    if (r.error) return setMessage({text: r.error, bad: true});
    if (mode === "DHCP" && value !== "dhcp") { const l = renewLease(n.name); return setMessage({text: `Switched to DHCP. ${l.output}`, bad: !l.ok}); }
    setMessage({text: mode === "DHCP" ? "Still on DHCP; nothing changed." : `Static address ${f.addr.value.trim()} saved.`, bad: false});
  };
  return <><form onSubmit={submit}><label>Address assignment<select value={mode} onChange={e => setMode(e.target.value)}><option>Static</option><option>DHCP</option></select></label>
    <label>IPv4 address / prefix<input required disabled={mode === "DHCP"} name="addr" defaultValue={value === "dhcp" ? "" : value ?? ""} placeholder="10.0.0.10/24"/></label>
    <label>Default gateway<input name="gateway" disabled={mode === "DHCP"} defaultValue={n.gw || ""} placeholder={mode === "DHCP" ? "given by DHCP" : "10.0.0.1"}/></label>
    <label>DNS server<input name="dns" disabled={!dnsCmd} defaultValue={dnsNow || ""} placeholder={dnsCmd ? "10.0.0.53" : ""}/></label>
    {!dnsCmd && <Why>The DNS server field is off: {SUPPORT_HINT}.</Why>}
    <button className="dw-primary">Apply settings</button>
    <p role="status" className={message.bad ? "bad" : ""}>{message.text}</p></form>
    {mode === "DHCP" && <DhcpStatus n={n} S={S} iface={iface}/>}</>;
}

function Ipv6Config({n, S, iface}) {
  const now = ipv6Settings(n, iface), [mode, setMode] = useState(now.mode), [message, setMessage] = useState({text: "", bad: false});
  const live = (cliState(n.name, S).addresses6 || []).find(a => a.interface === iface);
  const gateway = (cliState(n.name, S).routes6 || []).find(r => r.prefix === "::/0" && r.interface === iface)?.nextHop;
  const submit = e => {
    e.preventDefault(); const f = e.currentTarget.elements;
    const next = {mode, address: mode === "static" ? f.address6.value.trim() : "", gateway: mode === "static" ? f.gateway6.value.trim() : ""};
    const problem = ipv6Problem(n, iface, next), refused = !problem && configureDevice(n.name, ipv6Commands(n, iface, next)).error;
    setMessage(problem || refused ? {text: problem || "These settings were not applied. Check the address and gateway, and any routes added on this computer.", bad: true} : {text: "IPv6 settings saved.", bad: false});
  };
  return <form onSubmit={submit} data-form="ipv6"><h4>IPv6</h4><label>IPv6 assignment<select value={mode} onChange={e => setMode(e.target.value)}><option value="off">Off</option><option value="auto">Automatic</option><option value="static">Static</option></select></label>
    {mode === "static" && <><label>IPv6 address / prefix<input required name="address6" defaultValue={now.address} placeholder="2001:db8:1::10/64" spellCheck={false}/></label>
      <label>IPv6 gateway<input name="gateway6" defaultValue={now.gateway} placeholder="2001:db8:1::1" spellCheck={false}/></label></>}
    <button className="dw-primary">Apply IPv6 settings</button>
    <p role="status" className={message.bad ? "bad" : ""}>{message.text}</p>
    {live && now.mode !== "off" && <div className="dw-status"><dl aria-label="IPv6 addresses now"><dt>Link-local</dt><dd>{live.linkLocal}</dd>
      <dt>Address</dt><dd>{live.addresses.map(a => a.address).join(", ") || "none yet"}</dd><dt>Gateway</dt><dd>{gateway || "none"}</dd></dl></div>}</form>;
}

// ---------------------------------------------------------------- Web Browser: http://host[:port]/path, host a name or an address

const parseUrl = text => { const m = /^(?:http:\/\/)?([^\s/:]+)(?::(\d{1,5}))?(\/[^\s#]*)?$/.exec(text.trim()); return m ? {host: m[1], port: m[2] ? +m[2] : 80, path: m[3] || "/"} : null; };
const isIp = h => /^\d{1,3}(\.\d{1,3}){3}$/.test(h) && h.split(".").every(x => +x <= 255);

function ProxySetting({n}) {
  const [message, setMessage] = useState({text: "", bad: false});
  const submit = e => {
    e.preventDefault();
    const address = e.currentTarget.elements.proxy.value.trim();
    if (address && !isIp(address)) return setMessage({text: "Enter an IPv4 address like 10.0.0.5, or leave the box empty.", bad: true});
    const refused = address || n.services?.webProxy ? configureDevice(n.name, [address ? `proxy ${address}` : "no proxy"]).error : "";
    setMessage(refused ? {text: refused, bad: true} : {text: address ? "Pages are now fetched through the proxy." : "Pages are fetched directly.", bad: false});
  };
  return <form className="dw-form row" aria-label="Web proxy" onSubmit={submit}>
    <label>Web proxy address<input key={n.services?.webProxy || ""} name="proxy" size="15" defaultValue={n.services?.webProxy || ""} placeholder="none" spellCheck={false}/></label>
    <button>Save proxy</button><span role="status" className={message.bad ? "bad" : ""}>{message.text}</span></form>;
}

function Browser({n}) {
  const [result, show] = useState(null);
  const proxy = n.services?.webProxy;
  const go = e => {
    e.preventDefault();
    const url = parseUrl(e.currentTarget.elements.address.value);
    if (!url || url.port < 1 || url.port > 65535) return show({error: "Enter an address like http://10.0.0.2/, http://10.0.0.2:8080/page or http://www.school.lan/."});
    let ip = url.host;
    // With a web proxy set, the proxy looks the name up.
    if (!proxy && !isIp(ip)) { const r = resolveForBrowser(n.name, url.host); if (r.error) return show({error: r.error}); ip = r.ip; }
    try {
      const r = runDeviceAction(n.name, {do: "tcp", dst: ip, port: url.port, http: url.path, host: url.host, body: true});
      if (!r.ok || !r.status) return show({error: r.error || "No HTTP response received."});
      show({status: r.status, via: proxy ? `through the proxy ${proxy}` : ip !== url.host ? `${url.host} is ${ip}` : "", body: r.body});
    } catch (err) { show({error: err.message}); }
  };
  return <><form className="dw-form" onSubmit={go}><label>Address<input name="address" placeholder="http://10.0.0.2/  or  http://www.school.lan:8080/" required spellCheck={false}/></label><button>Fetch</button></form>
    {result && <div className="dw-page">{result.error || <><strong>HTTP {result.status}</strong>{result.via && <small> ({result.via})</small>}{/<\/?[a-z][\s\S]*>/i.test(result.body) ? <iframe className="dw-render" title="Page" sandbox="" srcDoc={result.body}/> : <pre>{result.body}</pre>}</>}</div>}
    <ProxySetting n={n}/></>;
}

export default function Desktop({n, S}) {
  const [tool, select] = useState("IP Configuration"), [choice, choose] = useState("");
  const station = !["AP", "LAP"].includes(n.model) && !n.wlan && nodeModelPorts(n).some(p => p.media === "wireless");
  // Every port the device has can be given an address: the configured ones first (IPv4 or IPv6), then the model's wired ports and the cabled ones.
  const wired = [...nodeModelPorts(n).filter(p => p.media !== "wireless").map(p => p.name), ...S.spec.links.flatMap(l => l.slice(0, 2)).filter(end => end.startsWith(n.name + ":")).map(end => end.slice(n.name.length + 1))];
  const names = [...new Set([...Object.keys(n.ifaces || {}), ...Object.keys(n.ifaces6 || {}), ...(n.slaac || []), ...(n.model === "IP-PHONE" ? [] : wired), ...(station ? ["Wlan0"] : [])])], iface = names.includes(choice) ? choice : names[0];
  const anyHttp = S.spec.nodes.some(d => d.services?.balancer || d.services?.filter || Object.values(d.services?.tcp || {}).includes("http"));
  const consoleTo = (S.spec.consoles || []).find(c => c[0] === n.name)?.[1], target = consoleTo && S.spec.nodes.find(d => d.name === consoleTo);
  const off = t => t === "Web Browser" && !anyHttp ? "No device in this lab serves HTTP. Start an HTTP listener on a server's Services tab first." : t === "Terminal" && !target ? "Connect a console cable from this device to a router or switch to use the Terminal" : undefined;
  return <div className="dw-layout"><aside>{["IP Configuration", ...(station ? ["Wireless"] : []), "Command Prompt", "Web Browser", "FTP", "Email", "Port Scanner", "Terminal"].map(t => <button key={t} data-tool={t} aria-disabled={off(t) ? true : undefined} title={off(t) || (t === "Terminal" ? `Open ${consoleTo}'s command line over the console cable` : undefined)} aria-pressed={t === tool} onClick={() => { if (!off(t)) select(t); }}>{t}</button>)}
    {["Web Browser", "Terminal"].filter(off).map(t => <Why key={t}>{t}: {off(t)}</Why>)}</aside>
    <div className="dw-content"><div hidden={tool !== "IP Configuration"}><h3>IP Configuration</h3>{iface ? <><label>Interface<select value={iface} onChange={e => choose(e.target.value)}>{names.map(i => <option key={i}>{i}</option>)}</select></label><IpConfig key={[iface, n.ifaces?.[iface], n.gw].join("/")} n={n} S={S} iface={iface}/>{n.model !== "IP-PHONE" && <Ipv6Config key={"6" + iface} n={n} S={S} iface={iface}/>}</> : <p>No interfaces configured: plug a cable into this device first.</p>}{n.kind === "host" && n.model !== "IP-PHONE" && iface !== "Wlan0" && <SupplicantSettings n={n}/>}</div>
    {tool === "Wireless" && station && <Wireless node={n}/> }
    <div hidden={tool !== "Command Prompt"}><Terminal n={n}/></div>
    {tool === "Terminal" && target && <div><h3>Terminal</h3><Terminal key={target.name} n={target} cli label={`Console cable to ${target.name}`}/></div>}
    {tool === "FTP" && <div><FtpClient n={n}/></div>}
    {tool === "Email" && <div><Email n={n}/></div>}
    {tool === "Port Scanner" && <div><PortScanner n={n}/></div>}
    <div hidden={tool !== "Web Browser"}><h3>Web Browser</h3>{anyHttp ? <Browser n={n}/> : <p>{off("Web Browser")}</p>}</div></div></div>;
}
