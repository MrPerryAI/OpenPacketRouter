import {useState} from "react";
import {runApplication} from "../../store.js";

export function FtpClient({n}) {
  const [result, setResult] = useState(null);
  const [operation, choose] = useState("ls"), [upload, setUpload] = useState("text");
  function submit(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setResult(runApplication(n.name, {do: "ftp", dst: form.get("server").trim(), user: form.get("user"),
      password: form.get("password"), mode: form.get("mode"), operation, name: form.get("filename"), to: form.get("newname") ?? undefined, file: upload === "text" && operation === "put" ? form.get("contents") : undefined}));
  }
  return <>
    <h3>FTP</h3>
    <form className="dw-form ftp-form" onSubmit={submit}>
      <label>Server<input name="server" required spellCheck={false}/></label>
      <label>Username<input name="user" required autoComplete="off"/></label>
      <label>Password<input name="password" type="password" required autoComplete="off"/></label>
      <label>Mode<select aria-label="Mode" name="mode" defaultValue="passive"><option value="passive">Passive</option><option value="active">Active</option></select></label>
      <label>Action<select aria-label="Action" value={operation} onChange={event => { choose(event.target.value); setResult(null); }}>
        <option value="ls">List files</option><option value="get">Get a file</option><option value="put">Put a file</option>
        <option value="delete">Delete a file</option><option value="rename">Rename a file</option>
      </select></label>
      {operation !== "ls" && <label>File name<input name="filename" required spellCheck={false}/></label>}
      {operation === "rename" && <label>New name<input name="newname" required spellCheck={false}/></label>}
      {operation === "put" && <label>Upload from<select value={upload} onChange={event => setUpload(event.target.value)}>
        <option value="text">New text file</option><option value="saved">File on this computer</option>
      </select></label>}
      {operation === "put" && upload === "text" && <label>File text<textarea name="contents" rows="4"/></label>}
      <button>{{ls: "List files", get: "Get file", put: "Put file", delete: "Delete file", rename: "Rename file"}[operation]}</button>
    </form>
    {result && (result.ok ? <div role="status">
      {operation === "delete" ? "Deleted." : operation === "rename" ? "Renamed." : result.names ? (result.names.length ? <ul>{result.names.map(name => <li key={name}>{name}</li>)}</ul> : "No files") :
        <><p>{operation === "get" ? "Received" : "Uploaded"} {result.bytes} bytes.</p>{typeof result.file === "string" && result.file && <pre>{result.file}</pre>}</>}
    </div> : <p role="alert">{result.error}</p>)}
  </>;
}

export function Email({n}) {
  const [result, setResult] = useState(null), [inbox, setInbox] = useState(null);
  const [account, setAccount] = useState({smtp: "", pop: "", user: "", password: ""});
  const field = (key, name, type = "text") => <label>{name}<input type={type} value={account[key]} autoComplete="off"
    spellCheck={false} onChange={event => setAccount({...account, [key]: event.target.value})}/></label>;
  function receive(event) {
    event.preventDefault();
    setInbox(runApplication(n.name, {do: "mailReceive", dst: account.pop.trim(), user: account.user.trim(), password: account.password}));
  }
  function send(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setResult(runApplication(n.name, {do: "mailSend", dst: account.smtp.trim(), from: account.user.trim(),
      to: form.get("to").trim(), subject: form.get("subject"), body: form.get("body")}));
  }
  return <>
    <h3>Email</h3>
    <form className="dw-form" onSubmit={receive} aria-label="Mail account">
      {field("smtp", "Outgoing server (SMTP)")}
      {field("pop", "Incoming server (POP3)")}
      {field("user", "Email address", "email")}
      {field("password", "Password", "password")}
      <button>Receive</button>
    </form>
    {inbox && (inbox.ok ? <section aria-label="Inbox">
      <h4>Inbox</h4>
      {inbox.messages.length ? inbox.messages.map((message, i) => <details key={i}>
        <summary>{message.subject || "No subject"} — {message.from}</summary><pre>{message.body}</pre>
      </details>) : <p role="status">No messages.</p>}
    </section> : <p role="alert">{inbox.error}</p>)}
    <h4>Compose</h4>
    <form className="dw-form" onSubmit={send} aria-label="Compose email">
      <label>To<input name="to" type="email" required/></label>
      <label>Subject<input name="subject"/></label>
      <label>Message<textarea name="body" rows="5"/></label>
      <button>Send</button>
    </form>
    {result && (result.ok ? <p role="status">Message sent.</p> : <p role="alert">{result.error}</p>)}
  </>;
}

/** A TCP connect scan of one host: which ports accept a connection, which refuse it and which give no answer (engine/src/scan.js). */
export function PortScanner({n}) {
  const [result, setResult] = useState(null);
  function submit(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setResult(runApplication(n.name, {do: "scan", dst: form.get("target").trim(), ports: form.get("ports").trim() || "1-1024"}));
  }
  const rows = result?.ok ? result.results.filter(r => r.state !== "closed") : [];
  return <>
    <h3>Port Scanner</h3>
    <form className="dw-form" onSubmit={submit}>
      <label>Host<input name="target" required spellCheck={false} placeholder="10.2.0.10"/></label>
      <label>Ports<input name="ports" spellCheck={false} defaultValue="1-1024" placeholder="22,80,1000-1024"/></label>
      <button>Scan</button>
    </form>
    {result && (result.ok ? <div role="status">
      <p>{result.scanned} port{result.scanned === 1 ? "" : "s"} tried on {result.target}: {result.open.length} open, {result.closed.length} closed, {result.filtered.length} filtered.</p>
      {rows.length > 0 && <table><thead><tr><th>Port</th><th>State</th></tr></thead><tbody>{rows.slice(0, 200).map(r => <tr key={r.port}><td>{r.port}</td><td>{r.state}</td></tr>)}</tbody></table>}
      {rows.length > 200 && <p>The first 200 of {rows.length} open or filtered ports are listed.</p>}
      {result.filtered.length > 0 && <p>A filtered port gave no answer: a firewall or another device on the way drops those connections.</p>}
    </div> : <p role="alert">{result.error}</p>)}
  </>;
}
