// The Services tab: what a server or router serves (DHCP pools and relay, DNS names, HTTP, NTP, syslog).
// It reads the CLI's own model (servicesOf) and writes by sending the CLI commands a student would type, all or nothing.
import {wirelessWord} from "../../../../cli/src/wireless.js";
import {TYPES} from "../../../../cli/src/types.js";
import {useState} from "react";
import {fileSize, validFileName} from "../../../../engine/src/files.js";
import {Monitoring, Multicast, Traffic} from "./Monitoring.jsx";
import {configureDevice, servicesOf, cliState, accountingRecords, useStore} from "../../store.js";
import {Field, Why, useRunner, CommandLog} from "./Config.jsx";
import {LoadBalancer, WebFilter} from "./WebServices.jsx";
import {MqttBroker} from "./IotDevice.jsx";
import Dhcp6 from "./Dhcp6.jsx";

const ipRe = /^\d{1,3}(\.\d{1,3}){3}$/;
const ipOk = v => ipRe.test(v) && v.split(".").every(x => +x <= 255);
const maskOf = prefix => { const m = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0; return [24, 16, 8, 0].map(s => (m >>> s) & 255).join("."); };
const lease = s => s === null ? "default" : s % 3600 === 0 ? `${s / 3600} h` : s % 60 === 0 ? `${s / 60} min` : `${s} s`;

function Dhcp({n, sv, run, setError}) {
  const [draft, setDraft] = useState({name: "", network: "", first: "", last: "", router: "", dns: "", lease: ""}), [msg, setMsg] = useState("");
  const set = k => e => setDraft({...draft, [k]: e.target.value});
  const edit = p => { setError(""); setMsg(""); setDraft({name: p.name, network: "", first: p.range?.[0] || "", last: p.range?.[1] || "", router: p.router || "", dns: p.dns || "", lease: p.lease === null ? "" : String(p.lease)}); };
  const submit = e => {
    e.preventDefault(); setMsg("");
    const d = Object.fromEntries(Object.entries(draft).map(([k, v]) => [k, v.trim()]));
    if (!/^[\w.-]+$/.test(d.name)) return setMsg("Give the pool a name (letters, digits, dot, dash).");
    let net = null;
    if (d.network) { const m = /^(\d+\.\d+\.\d+\.\d+)\/(\d+)$/.exec(d.network); if (!m || !ipOk(m[1]) || +m[2] > 30) return setMsg("Network is an address and prefix like 10.0.0.0/24 (at most /30)."); net = `network ${m[1]} ${maskOf(+m[2])}`; }
    if (!!d.first !== !!d.last) return setMsg("Give both the first and the last address of the range, or neither.");
    for (const [what, v] of [["First address", d.first], ["Last address", d.last], ["Gateway", d.router], ["DNS server", d.dns]]) if (v && !ipOk(v)) return setMsg(`${what} must be an IPv4 address like 10.0.0.1.`);
    if (d.lease && !/^\d+$/.test(d.lease)) return setMsg("Lease is a number of seconds.");
    if (!net && !d.first && !sv.pools.some(p => p.name === d.name)) return setMsg("A new pool needs a network (like 10.0.0.0/24) or a first and last address.");
    run(`ip dhcp pool ${d.name}`, net || [], d.first ? `range ${d.first} ${d.last}` : [], d.router ? `default-router ${d.router}` : [], d.dns ? `dns-server ${d.dns}` : [], d.lease ? `lease ${d.lease}` : []);
  };
  const excl = e => {
    e.preventDefault(); const f = e.currentTarget.elements, lo = f.lo.value.trim(), hi = f.hi.value.trim(); setMsg("");
    if (!ipOk(lo) || (hi && !ipOk(hi))) return setMsg("Excluded addresses must be IPv4 addresses like 10.0.0.1.");
    if (run(`ip dhcp excluded-address ${lo}${hi ? " " + hi : ""}`)) e.currentTarget.reset();
  };
  const clients = Object.keys(n.ifaces || {});
  return <>
    <p className="dw-note">{n.kind === "switch" ? "A switch hands out addresses on its VLANs: add one pool for each VLAN network."
      : `${n.kind === "router" ? "A router hands out addresses on its own LANs." : "This server hands out addresses to clients on its LAN, or to clients a router relays for."} The first pool serves the network this device is directly on; later pools serve relayed networks (their network mask is part of the pool).`}</p>
    {sv.pools.length ? <table className="dw-table"><thead><tr><th>Pool</th><th>Range</th><th>Mask</th><th>Gateway</th><th>DNS</th><th>Lease</th><th/></tr></thead><tbody>{sv.pools.map(p => <tr key={p.name} data-pool={p.name}>
      <td><code>{p.name}</code>{n.kind === "switch" ? "" : p.first ? " (local)" : " (relayed)"}</td><td>{p.range ? `${p.range[0]} - ${p.range[1]}` : "not set"}</td><td>{p.netmask || (p.first ? "from the interface" : "not set")}</td><td>{p.router || "none"}</td><td>{p.dns || "none"}</td><td>{lease(p.lease)}</td>
      <td><button onClick={() => edit(p)}>Edit</button> <button onClick={() => run(`no ip dhcp pool ${p.name}`)}>Delete</button></td></tr>)}</tbody></table> : <p>No DHCP pools yet.</p>}
    <h4 className="dw-sub">Add or change a pool</h4>
    <form className="dw-form row pool" onSubmit={submit} aria-label="DHCP pool">
      <label>Pool name<input name="pname" value={draft.name} onChange={set("name")} size="10" placeholder="LAN"/></label>
      <label>Network (sets the range)<input name="network" value={draft.network} onChange={set("network")} placeholder="10.0.0.0/24" size="14" spellCheck={false}/></label>
      <label>First address<input name="first" value={draft.first} onChange={set("first")} size="12" placeholder="10.0.0.100" spellCheck={false}/></label>
      <label>Last address<input name="last" value={draft.last} onChange={set("last")} size="12" placeholder="10.0.0.150" spellCheck={false}/></label>
      <label>Gateway<input name="router" value={draft.router} onChange={set("router")} size="12" placeholder="10.0.0.1" spellCheck={false}/></label>
      <label>DNS server<input name="dns" value={draft.dns} onChange={set("dns")} size="12" placeholder="10.0.0.53" spellCheck={false}/></label>
      <label>Lease (s)<input name="lease" value={draft.lease} onChange={set("lease")} size="7" placeholder="3600"/></label>
      <button>Save pool</button><Why>{msg}</Why></form>
    <p className="dw-note">Empty fields stay as they are. A network fills in the usable addresses of that subnet; the first and last address then narrow the range.</p>
    <h4 className="dw-sub">Excluded addresses (never handed out, in every pool)</h4>
    {sv.excluded.length ? <ul className="dw-list">{sv.excluded.map(([lo, hi]) => <li key={lo + hi}><code>{lo === hi ? lo : `${lo} - ${hi}`}</code> <button onClick={() => run(`no ip dhcp excluded-address ${lo}${lo === hi ? "" : " " + hi}`)}>Remove</button></li>)}</ul> : <p>None.</p>}
    <form className="dw-form row" onSubmit={excl} aria-label="Excluded addresses"><label>First<input name="lo" size="12" placeholder="10.0.0.1" spellCheck={false}/></label><label>Last (optional)<input name="hi" size="12" placeholder="10.0.0.10" spellCheck={false}/></label><button>Exclude</button></form>
    {(n.kind === "router" || n.kind === "switch") && <Relay n={n} sv={sv} run={run} clients={clients}/>}</>;
}

/** A router serves both address families; the other devices here serve IPv4 only. */
function DhcpSection({n, sv, run, setError}) {
  const [family, choose] = useState("IPv4");
  if (!sv.dhcp6) return <Dhcp n={n} sv={sv} run={run} setError={setError}/>;
  return <>
    <div className="seg-group dw-family" role="group" aria-label="Address family">{["IPv4", "IPv6"].map(f => <button key={f} className={f === family ? "on" : ""} aria-pressed={f === family} onClick={() => { choose(f); setError(""); }}>{f}</button>)}</div>
    {family === "IPv4" ? <Dhcp n={n} sv={sv} run={run} setError={setError}/> : <Dhcp6 sv={sv.dhcp6} run={run} setError={setError}/>}</>;
}

function Relay({n, sv, run, clients}) {
  const [msg, setMsg] = useState("");
  return <>
    <h4 className="dw-sub">DHCP relay (ip helper-address)</h4>
    <p className="dw-note">An interface with a helper address forwards the DHCP requests it hears to that server. Use it where the clients' LAN has no DHCP server of its own.</p>
    {Object.keys(sv.relay).length ? <ul className="dw-list">{Object.entries(sv.relay).flatMap(([iface, servers]) => servers.map(s => <li key={iface + s}><code>{iface}</code> forwards to <code>{s}</code> <button onClick={() => run(`interface ${iface}`, `no ip helper-address ${s}`)}>Remove</button></li>))}</ul> : <p>No interface relays DHCP.</p>}
    {clients.length ? <form className="dw-form row" aria-label="DHCP relay" onSubmit={e => { e.preventDefault(); const f = e.currentTarget.elements, a = f.server.value.trim(); setMsg("");
      if (!ipOk(a)) return setMsg("The DHCP server is an IPv4 address like 10.0.0.2.");
      if (run(`interface ${f.iface.value}`, `ip helper-address ${a}`)) e.currentTarget.reset(); }}>
      <label>Interface<select name="iface">{clients.map(i => <option key={i}>{i}</option>)}</select></label>
      <label>DHCP server address<input name="server" size="14" placeholder="10.0.0.2" spellCheck={false}/></label><button>Add helper</button><Why>{msg}</Why></form>
      : <Why>This router has no addressed interface yet: give one an address on the Config tab first.</Why>}</>;
}

// Each record type: what its value is called, an example, and what the box for the name holds.
const RECORDS = {
  A: {value: "IPv4 address", example: "10.0.0.2"}, AAAA: {value: "IPv6 address", example: "2001:db8::2"}, CNAME: {value: "Real name", example: "web.school.lan"},
  MX: {value: "Mail server", example: "mail.school.lan"}, NS: {value: "Name server", example: "ns.school.lan"}, PTR: {name: "Address", nameExample: "10.0.0.2", value: "Name", example: "web.school.lan"},
  TXT: {value: "Text", example: "Room 12 server"},
};

function Dns({sv, run}) {
  const [msg, setMsg] = useState(""), [type, setType] = useState("A"), what = RECORDS[type];
  const rows = [...Object.entries(sv.hosts).map(([name, value]) => ({name, type: value.includes(":") ? "AAAA" : "A", shown: value, remove: `no ip host ${name}`})),
    ...sv.records.map(r => ({name: r.name, type: r.type, shown: r.priority !== undefined ? `${r.value} (preference ${r.priority})` : r.value,
      remove: `no ip dns record ${r.name} ${r.type.toLowerCase()}${["AAAA", "MX", "NS", "TXT"].includes(r.type) ? ` ${r.value}` : ""}`}))];
  const submit = e => {
    e.preventDefault();
    const f = e.currentTarget.elements, name = f.host.value.trim(), value = f.addr.value.trim(), preference = f.preference?.value.trim();
    setMsg("");
    if (!name || !value) return setMsg("Fill in both boxes.");
    if (type !== "PTR" && !/^[A-Za-z0-9._-]+$/.test(name)) return setMsg("A name is letters, digits, dots and dashes, like www.school.lan.");
    if (type === "A" && !ipOk(value)) return setMsg("The address must be an IPv4 address like 10.0.0.2.");
    if (type === "MX" && !(/^\d+$/.test(preference) && +preference <= 65535)) return setMsg("The preference is a number from 0 to 65535. The lowest is tried first.");
    if (run(type === "A" ? `ip host ${name} ${value}` : `ip dns record ${name} ${type.toLowerCase()} ${type === "MX" ? `${preference} ` : ""}${value}`)) e.currentTarget.reset();
  };
  return <>
    <p className="dw-note">A DNS server answers questions about the names listed here. Names are kept even while the server is off, but nothing answers until it is on. Turning the server off forgets the names.</p>
    <div className="dw-setting"><span>DNS server: <strong>{sv.dnsOn ? "on" : "off"}</strong></span>
      <button onClick={() => run(sv.dnsOn ? "no ip dns server" : "ip dns server")}>{sv.dnsOn ? "Turn off (forgets the names)" : "Turn on"}</button></div>
    {rows.length ? <table className="dw-table"><thead><tr><th>Name</th><th>Type</th><th>Value</th><th/></tr></thead><tbody>{rows.map(r => <tr key={r.remove}><td><code>{r.name}</code></td><td>{r.type}</td><td>{r.shown}</td><td><button onClick={() => run(r.remove)}>Remove</button></td></tr>)}</tbody></table> : <p>No records yet.</p>}
    <form className="dw-form row" aria-label="DNS record" onSubmit={submit}>
      <label>Type<select name="type" value={type} onChange={e => { setType(e.target.value); setMsg(""); }}>{Object.keys(RECORDS).map(t => <option key={t}>{t}</option>)}</select></label>
      <label>{what.name ?? "Name"}<input name="host" placeholder={what.nameExample ?? (type === "MX" || type === "NS" ? "school.lan" : "www.school.lan")} spellCheck={false}/></label>
      {type === "MX" && <label>Preference<input name="preference" defaultValue="10" size="5" inputMode="numeric"/></label>}
      <label>{what.value}<input name="addr" placeholder={what.example} size="18" spellCheck={false}/></label><button>Add record</button><Why>{msg}</Why></form>
    {rows.length > 0 && !sv.dnsOn && <Why>These names are saved, but the DNS server is off, so nothing answers queries yet.</Why>}</>;
}

function Https({sv, run, name}) {
  const [msg, setMsg] = useState("");
  const ports = Object.entries(sv.tcp).filter(([, k]) => k === "https").map(([port]) => port);
  return <>
    <h4 className="dw-sub">HTTPS</h4>
    <div className="dw-setting"><span>HTTPS: <strong>{ports.length ? `on, port ${ports.join(", ")}` : "off"}</strong></span>
      <button onClick={() => ports.length ? run(...ports.map(p => `no service tcp-https ${p}`)) : run("service tcp-https 443")}>{ports.length ? "Turn off" : "Turn on"}</button></div>
    <Field label="Name on the certificate" value={sv.certificate || ""} placeholder={name} action="Save name"
      apply={v => {
        setMsg("");
        if (v && !TYPES["host-name"].test(v)) { setMsg("A name is letters, numbers, dots and dashes, like www.school.lan."); return false; }
        return run(v ? `https certificate ${v}` : "no https certificate");
      }}/>
    <Why>{msg}</Why></>;
}

function Http({sv, run, name}) {
  const [msg, setMsg] = useState(""), [edit, setEdit] = useState(null), listeners = Object.entries(sv.tcp).filter(([, k]) => k === "http").map(([port]) => port), others = Object.entries(sv.tcp).filter(([, k]) => k !== "http" && k !== "https");
  const pages = Object.entries(sv.http);
  return <>
    <p className="dw-note">An HTTP listener answers web requests on a TCP port. HTTPS serves the same pages and keeps their text out of a capture. Pages are only served while one of them is on.</p>
    <p>Listening on: {listeners.length ? listeners.map(p => <span key={p}><code>{p}</code> <button onClick={() => run(`no service tcp-http ${p}`)}>Stop</button> </span>) : <strong>nothing</strong>}</p>
    {others.length > 0 && <p className="dw-note">Other TCP services: {others.map(([p, k]) => `${p} (${k})`).join(", ")}. Set these in the CLI.</p>}
    <form className="dw-form row" aria-label="HTTP listener" onSubmit={e => { e.preventDefault(); const p = e.currentTarget.elements.port.value.trim(); setMsg("");
      if (!(/^\d+$/.test(p) && +p >= 1 && +p <= 65535)) return setMsg("Port is a whole number from 1 to 65535.");
      run(`service tcp-http ${+p}`); }}><label>Listen on port<input name="port" size="7" defaultValue="80"/></label><button>Start listener</button><Why>{msg}</Why></form>
    <Https sv={sv} run={run} name={name}/>
    <h4 className="dw-sub">Pages</h4>
    {pages.length ? <table className="dw-table"><thead><tr><th>Path</th><th>Text</th><th/></tr></thead><tbody>{pages.map(([path, body]) => <tr key={path}><td><code>{path}</code></td><td>{body.length > 60 ? body.slice(0, 60) + "..." : body}</td><td><button onClick={() => setEdit({path, text: body})}>Edit</button> <button onClick={() => run(`no http page ${path}`)}>Remove</button></td></tr>)}</tbody></table> : <p>No pages yet.</p>}
    {pages.length > 0 && !listeners.length && !Object.values(sv.tcp).includes("https") && <Why>These pages are saved, but there is no HTTP listener and HTTPS is off, so nothing serves them.</Why>}
    <form key={edit ? edit.path : "new"} className="dw-form" aria-label="HTTP page" onSubmit={e => { e.preventDefault(); const f = e.currentTarget.elements, path = f.path.value.trim(), text = f.text.value; setMsg("");
      if (!path.startsWith("/")) return setMsg("A path starts with /, like / or /about.");
      if (!text.trim()) return setMsg("Type the text the page shows.");
      if (run(`http page ${path} ${encodeURIComponent(text.trim())}`)) { setEdit(null); e.currentTarget.reset(); } }}>
      <label>Path<input name="path" defaultValue={edit ? edit.path : "/"} size="14" spellCheck={false}/></label><label>Page text<textarea name="text" rows="6" defaultValue={edit ? edit.text : ""} placeholder="Welcome to the class server, or HTML like <h1>Welcome</h1>"/></label><button>Save page</button><Why>{msg}</Why></form></>;
}

function Clock({sv, run, n}) {
  const S = useStore(), st = cliState(n.name, S), got = st.syslog || [], queries = (st.ntp && st.ntp.requests) || [];
  return <>
    <h4 className="dw-sub">NTP time server</h4>
    <p className="dw-note">Answers NTP queries (UDP 123) with its stratum. This is a teaching model: clients can query it, but a client's own clock is not set from the answer.</p>
    <p>NTP server: <strong>{sv.ntp ? `on, stratum ${sv.ntp}` : "off"}</strong>{sv.ntp ? ` (${queries.length} quer${queries.length === 1 ? "y" : "ies"} answered at this point of the run)` : ""}</p>
    <Field label="Stratum (1 to 15)" value={sv.ntp ? String(sv.ntp) : "2"} action={sv.ntp ? "Change stratum" : "Turn on"} apply={v => /^\d+$/.test(v) && +v >= 1 && +v <= 15 ? run(`service ntp ${+v}`) : false}
      extra={sv.ntp ? <button type="button" onClick={() => run("no service ntp")}>Turn off</button> : null}/>
    <h4 className="dw-sub">Syslog collector</h4>
    <p className="dw-note">Collects the log messages other devices send to it (UDP 514). Devices send messages when a script or action sends them; they do not log their own events yet.</p>
    <div className="dw-setting"><span>Syslog collector: <strong>{sv.syslog ? "on" : "off"}</strong></span><button onClick={() => run(sv.syslog ? "no service syslog" : "service syslog")}>{sv.syslog ? "Turn off" : "Turn on"}</button></div>
    {sv.syslog && (got.length ? <pre className="dw-pre">{got.map(m => typeof m === "string" ? m : JSON.stringify(m)).join("\n")}</pre> : <p className="dw-note">No messages received at this point of the run.</p>)}</>;
}

function Tftp({sv, run}) {
  const [message, setMessage] = useState("");
  const on = !!sv.tftp && sv.tftp.enabled !== false;
  const files = Object.entries(sv.tftp?.files || {});
  function add(e) {
    e.preventDefault();
    const form = e.currentTarget, fields = form.elements;
    const name = fields.filename.value.trim(), size = fields.bytes.value;
    setMessage("");
    if (!validFileName(name)) return setMessage("Use letters, numbers, dots, underscores or hyphens in the file name.");
    if (Object.hasOwn(sv.tftp?.files || {}, name)) return setMessage("A file with that name already exists.");
    if (size && (!/^\d+$/.test(size) || Number(size) > 67108864)) return setMessage("Enter a size from 0 to 67,108,864 bytes.");
    if (size && fields.contents.value) return setMessage("Enter text or a practice file size.");
    const file = size ? {size: Number(size)} : fields.contents.value;
    if (run(`tftp file ${name} ${encodeURIComponent(JSON.stringify(file))}`)) form.reset();
  }
  return <>
    <div className="dw-setting"><span>Server {on ? "on" : "off"}</span>
      <button onClick={() => run(on ? "no service tftp" : "service tftp")}>{on ? "Turn off" : "Turn on"}</button></div>
    {files.length ? <table className="dw-table"><thead><tr><th>File</th><th>Bytes</th><th/></tr></thead><tbody>
      {files.map(([name, file]) => <tr key={name}><td><details><summary className="tftp-name">{name}</summary>
        {typeof file === "string" && <pre className="dw-pre">{file || "Empty file"}</pre>}
        {file.size !== undefined && <p>Zero-filled practice file</p>}
        {file.hex !== undefined && <>
          {file.hex.length > 512 && <p>First 256 bytes</p>}
          <pre className="dw-pre">{file.hex.slice(0, 512).match(/../g)?.join(" ") || "Empty file"}</pre>
        </>}
      </details></td><td>{fileSize(file)}</td><td><button aria-label={`Remove ${name}`} onClick={() => run(`no tftp file ${name}`)}>Remove</button></td></tr>)}
    </tbody></table> : <p>No files.</p>}
    <form className="dw-form tftp-form" onSubmit={add} aria-label="Add TFTP file">
      <label>File name<input name="filename" required spellCheck={false}/></label>
      <label>Practice file size (bytes, optional)<input name="bytes" inputMode="numeric"/></label>
      <label className="tftp-text">Text<textarea name="contents" rows="3"/></label>
      <button>Add file</button><Why>{message}</Why>
    </form>
  </>;
}

const RIGHTS = [["read", "Read"], ["write", "Write"], ["delete", "Delete"], ["rename", "Rename"], ["list", "List"]];
function Rights({user, config, run}) {
  const have = config.rights?.[user] ?? RIGHTS.map(([key]) => key);
  const set = (key, on) => {
    const next = RIGHTS.map(([k]) => k).filter(k => k === key ? on : have.includes(k));
    run(`ftp rights ${user} ${next.length === RIGHTS.length ? "all" : next.join(",") || "none"}`);
  };
  return <span className="ftp-rights" role="group" aria-label={`What ${user} may do`}>{RIGHTS.map(([key, label]) =>
    <label key={key} className="dw-check"><input type="checkbox" checked={have.includes(key)} onChange={e => set(key, e.target.checked)}/> {label}</label>)}</span>;
}

function Accounts({service, config, run}) {
  const [message, setMessage] = useState("");
  const mail = service === "mail";
  function add(event) {
    event.preventDefault();
    const form = event.currentTarget, data = new FormData(form);
    const user = data.get("user").trim(), password = data.get("password");
    const valid = mail ? /^[\w.+-]+@[\w-]+(?:\.[\w-]+)*$/.test(user) : /^[\w.-]{1,64}$/.test(user);
    if (!valid || !/^[!-~]{1,128}$/.test(password)) {
      setMessage(mail ? "Enter a mailbox address and a password without spaces." : "Enter an account name and password without spaces.");
      return;
    }
    setMessage("");
    if (run(`${service} user ${user} ${password}`)) form.reset();
  }
  return <>
    {config ? <button onClick={() => run(`no service ${service}`)}>Remove service and accounts</button> :
      <button onClick={() => run(`service ${service}`)}>Start service</button>}
    {config && <>
      <h4>{mail ? "Mailboxes" : "Accounts"}</h4>
      <ul>{Object.keys(config.users).map(user => <li key={user}>{user}{" "}
        <button aria-label={`Remove ${user}`} onClick={() => run(`no ${service} user ${user}`)}>Remove</button>
        {service === "ftp" && <Rights user={user} config={config} run={run}/>}
      </li>)}</ul>
      <form className="dw-form" onSubmit={add}>
        <label>{mail ? "Email address" : "Username"}<input name="user" required autoComplete="off"/></label>
        <label>Password<input name="password" type="password" required autoComplete="off"/></label>
        <button>Save account</button>
      </form>
      {message && <p role="alert">{message}</p>}
    </>}
  </>;
}

function FtpServer({sv, run}) {
  const [message, setMessage] = useState("");
  function add(event) {
    event.preventDefault();
    const form = event.currentTarget, data = new FormData(form), name = data.get("filename").trim();
    if (!validFileName(name)) { setMessage("Enter a file name using letters, numbers, dots, underscores or hyphens."); return; }
    setMessage("");
    if (run(`ftp file ${name} ${encodeURIComponent(JSON.stringify(data.get("contents")))}`)) form.reset();
  }
  return <>
    <Accounts service="ftp" config={sv.ftp} run={run}/>
    {sv.ftp && <>
      <h4>Files</h4>
      <ul>{sv.ftpFileNames.map(name => <li key={name}>{name}{" "}
        {Object.hasOwn(sv.ftp.files || {}, name) && <button aria-label={`Remove ${name}`} onClick={() => run(`no ftp file ${name}`)}>Remove</button>}
      </li>)}</ul>
      <form className="dw-form" onSubmit={add}>
        <label>File name<input name="filename" required spellCheck={false}/></label>
        <label>File text<textarea name="contents" rows="4"/></label>
        <button>Save file</button>
      </form>
      {message && <p role="alert">{message}</p>}
    </>}
  </>;
}

// The two sign-in services of a server device. A TACACS+ client has a key and a RADIUS client a secret; both keep their own accounts.
const AAA = {
  radius: {name: "RADIUS", enable: "radius server", disable: "no radius server", key: "secret", keyLabel: "Client shared secret", records: "RADIUS"},
  tacacs: {name: "TACACS+", enable: "tacacs service", disable: "no tacacs service", key: "key", keyLabel: "Client key", records: "TACACS+"},
};

function AaaService({node, type}) {
  const {name, enable, disable, key: keyWord, keyLabel, records} = AAA[type];
  const config = node.services?.[type];
  const [error, setError] = useState("");
  useStore(S => S.clock?.t);   // records arrive while the network runs
  const log = accountingRecords(node.name).filter(e => e.protocol === records);
  function apply(command) {
    const result = configureDevice(node.name, [command]);
    setError(result.error.replace(/^%\s*/, ""));
    return !result.error;
  }
  function entry(event, kind, valueName) {
    event.preventDefault();
    const form = event.currentTarget;
    const key = form.elements.key.value;
    const value = form.elements.value.value;
    const command = `${type} ${kind} ${kind === "client" ? key.trim() : wirelessWord(key)} ${valueName} ${wirelessWord(value)}`;
    if (!apply(command)) return;
    const full = form.elements.full;
    if (full && full.checked) apply(`${type} user ${wirelessWord(key)} privilege 15`);
    else if (full && config.privilege?.[key] !== undefined) apply(`no ${type} user ${wirelessWord(key)} privilege`);
    if (kind === "user" && type === "radius") {
      const user = wirelessWord(key), vlan = form.elements.vlan.value.trim();
      if (vlan) apply(`radius user ${user} vlan ${wirelessWord(vlan)}`); else if (config.vlan?.[key]) apply(`no radius user ${user} vlan`);
      if (form.elements.voice.checked) apply(`radius user ${user} voice`); else if (config.voice?.[key]) apply(`no radius user ${user} voice`);
    }
    form.reset();
  }
  return <>
    <button onClick={() => apply(config ? disable : enable)}>{config ? `Turn off ${name} and clear settings` : `Enable ${name}`}</button>
    {config && <>
      <h4>{name} clients</h4>
      <ul className="dw-list">{Object.keys(config.clients).map(address => <li key={address}>
        {address} <button aria-label={`Remove client ${address}`} onClick={() => apply(`no ${type} client ${address}`)}>Remove</button>
      </li>)}</ul>
      <form className="dw-form" aria-label={`Add ${name} client`} onSubmit={event => entry(event, "client", keyWord)}>
        <label>Client IPv4 address<input name="key" required /></label>
        <label>{keyLabel}<input name="value" type="password" autoComplete="new-password" required /></label>
        <button>Save client</button>
      </form>
      <h4>Users</h4>
      <ul className="dw-list">{Object.keys(config.users).map(username => <li key={username}>
        {username}{config.privilege?.[username] === 15 ? " (full access)" : ""}{config.vlan?.[username] ? ` (VLAN ${config.vlan[username]})` : ""}{config.voice?.[username] ? " (telephone)" : ""} <button aria-label={`Remove user ${username}`} onClick={() => apply(`no ${type} user ${wirelessWord(username)}`)}>Remove</button>
      </li>)}</ul>
      <form className="dw-form" aria-label={`Add ${name} user`} onSubmit={event => entry(event, "user", "password")}>
        <label>Username<input name="key" autoComplete="off" required /></label>
        <label>User password<input name="value" type="password" autoComplete="new-password" required /></label>
        <label className="dw-check"><input name="full" type="checkbox" /> Full access (privilege 15)</label>
        {type === "radius" && <><label>VLAN for a switch port<input name="vlan" placeholder="none" /></label><label className="dw-check"><input name="voice" type="checkbox" /> Telephone</label></>}
        <button>Save user</button>
      </form>
      <h4>Accounting log</h4>
      {log.length ? <table className="dw-table" aria-label={`${name} accounting log`}><thead><tr><th>Time</th><th>Session</th><th>User</th><th>Device</th></tr></thead>
        <tbody>{log.map((e, i) => <tr key={i}><td>{new Date(e.time).toISOString().slice(11, 19)}</td><td>{e.action === "start" ? "Started" : "Ended"}</td><td>{e.user || "no name"}</td><td>{e.client}</td></tr>)}</tbody></table>
        : <p>No sessions recorded.</p>}
    </>}
    {error && <p role="alert">{error}</p>}
  </>;
}

export default function Services({n}) {
  const sections = n.kind === "switch" ? ["DHCP"] : ["DHCP", "DNS", "HTTP", ...(n.kind === "router" ? [] : ["TFTP", "FTP", "Mail"]), ...(n.kind === "server" ? ["RADIUS", "TACACS+", "Load balancer", "Web filter"] : []), ...(n.kind === "host" ? [] : ["MQTT broker"]), "Time and logs", ...(n.kind === "router" ? [] : ["Traffic", "Monitoring"]), ...(["host", "server"].includes(n.kind) ? ["Multicast"] : [])], [section, choose] = useState("DHCP");
  const {run, log, error, setError} = useRunner(n), sv = servicesOf(n.name);
  return <><div className="dw-layout"><aside>{sections.map(s => <button key={s} aria-pressed={s === section} onClick={() => { choose(s); setError(""); }}>{s}</button>)}</aside>
    <div className="dw-content"><h3>{section === "DHCP" ? (n.kind === "router" || n.kind === "switch" ? "DHCP pools and relay" : "DHCP server") : section === "DNS" ? "DNS server" : section === "HTTP" ? "HTTP server" : section}</h3>
      {section === "DHCP" && <DhcpSection n={n} sv={sv} run={run} setError={setError}/>}
      {section === "DNS" && <Dns sv={sv} run={run}/>}
      {section === "HTTP" && <Http sv={sv} run={run} name={n.hostname || n.name}/>}
      {section === "TFTP" && <Tftp sv={sv} run={run}/>}
      {section === "FTP" && <FtpServer sv={sv} run={run}/>}
      {section === "Mail" && <Accounts service="mail" config={sv.mail} run={run}/>}
      {section === "RADIUS" && <AaaService key="radius" node={n} type="radius"/>}
      {section === "TACACS+" && <AaaService key="tacacs" node={n} type="tacacs"/>}
      {section === "Load balancer" && <LoadBalancer n={n} run={run} clear={() => setError("")}/>}
      {section === "MQTT broker" && <MqttBroker n={n} run={run}/>}
      {section === "Web filter" && <WebFilter n={n} run={run} clear={() => setError("")}/>}
      {section === "Time and logs" && <Clock n={n} sv={sv} run={run}/>}
      {section === "Traffic" && <Traffic n={n} run={run}/>}
      {section === "Monitoring" && <Monitoring n={n} run={run}/>}
      {section === "Multicast" && <Multicast n={n} run={run} setError={setError}/>}
      {error && <pre role="alert">{error}</pre>}</div></div>
    <CommandLog log={log}/></>;
}
