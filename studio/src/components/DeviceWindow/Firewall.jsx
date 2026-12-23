// The Firewall tab of a PC or server: on or off, what happens to incoming traffic, and the ordered rules with what each has matched.
// It reads the device's settings and writes them by sending the CLI commands a student would type.
import {useState} from "react";
import {cliState, useStore} from "../../store.js";
import {Why, useRunner, CommandLog} from "./Config.jsx";

const ADDRESS = /^((25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(25[0-5]|2[0-4]\d|1?\d?\d)$/;

export default function Firewall({n}) {
  useStore(S => S.clock?.t);   // the packet counts move while the network runs
  const {run, log, error} = useRunner(n), [message, setMessage] = useState(""), [protocol, setProtocol] = useState("tcp");
  const config = n.services?.hostFirewall, rules = config?.rules || [];
  const hits = cliState(n.name).firewallHits || [];

  function add(event) {
    event.preventDefault();
    const form = event.currentTarget, f = form.elements;
    const port = protocol === "icmp" ? "" : f.port.value.trim(), remote = f.remote.value.trim(), direction = f.direction.value;
    if (port && !(/^\d+$/.test(port) && +port >= 1 && +port <= 65535)) return setMessage("A port is a whole number from 1 to 65535.");
    if (remote && !ADDRESS.test(remote)) return setMessage("Enter an IPv4 address like 10.0.0.2, or leave the box empty.");
    setMessage("");
    if (run(`firewall ${f.action.value} ${direction} ${protocol}${port ? ` port ${port}` : ""}${remote ? ` ${direction === "in" ? "from" : "to"} ${remote}` : ""}`)) form.reset();
  }

  return <div>
    <h3>Firewall</h3>
    <div className="dw-setting"><span>Firewall <strong>{config?.enabled ? "on" : "off"}</strong></span>
      <button onClick={() => run(`firewall ${config?.enabled ? "off" : "on"}`)}>{config?.enabled ? "Turn off" : "Turn on"}</button></div>
    <label className="dw-setting">Incoming traffic that no rule matches
      <select value={config?.incoming || "allow"} onChange={e => run(`firewall default ${e.target.value}`)}><option value="allow">Allow</option><option value="block">Block</option></select></label>
    <p className="dw-note">Rules are read from the top, and the first one that matches decides. Replies to this computer's own traffic are always allowed. The firewall filters IPv4 only.</p>
    <h4 className="dw-sub">Rules</h4>
    {rules.length ? <table className="dw-table" aria-label="Firewall rules">
      <thead><tr><th>Rule</th><th>Action</th><th>Direction</th><th>Protocol</th><th>Port</th><th>Other computer</th><th>Packets</th><th/></tr></thead>
      <tbody>{rules.map((r, i) => <tr key={i}>
        <td>{i + 1}</td><td>{r.action === "block" ? "Block" : "Allow"}</td><td>{r.direction === "out" ? "Outgoing" : "Incoming"}</td>
        <td>{r.protocol?.toUpperCase() || "Any"}</td><td>{r.port || "Any"}</td><td>{r.remote || "Any"}</td><td>{hits[i] || 0}</td>
        <td><button disabled={!i} aria-label={`Move rule ${i + 1} up`} onClick={() => run(`firewall move ${i + 1} to ${i}`)}>Move up</button>{" "}
          <button aria-label={`Remove rule ${i + 1}`} onClick={() => run(`no firewall rule ${i + 1}`)}>Remove</button></td>
      </tr>)}</tbody></table> : <p>No rules.</p>}
    <form className="dw-form row" aria-label="Add firewall rule" onSubmit={add}>
      <label>Action<select name="action" defaultValue="block"><option value="block">Block</option><option value="allow">Allow</option></select></label>
      <label>Direction<select name="direction"><option value="in">Incoming</option><option value="out">Outgoing</option></select></label>
      <label>Protocol<select value={protocol} onChange={e => setProtocol(e.target.value)}><option value="tcp">TCP</option><option value="udp">UDP</option><option value="icmp">ICMP</option><option value="any">Any</option></select></label>
      <label>Port<input name="port" size="7" placeholder="any" disabled={protocol === "icmp"}/></label>
      <label>Other computer<input name="remote" size="15" placeholder="any" spellCheck={false}/></label>
      <button>Add rule</button><Why>{message}</Why></form>
    {error && <pre role="alert">{error}</pre>}
    <CommandLog log={log}/>
  </div>;
}
