// The load balancer and web filter sections of a server's Services tab (cli/commands/web.json has the commands).
import {useState} from "react";
import {cliState, useStore} from "../../store.js";
import {Why} from "./Config.jsx";

const ADDRESS = /^((25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(25[0-5]|2[0-4]\d|1?\d?\d)$/;
const SITE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i;
const notASite = text => ADDRESS.test(text) ? "The web filter matches site names, not addresses. Block the site's name, or add a rule on the computer's Firewall tab that blocks outgoing traffic to the address."
  : SITE.test(text) ? "" : "Enter a site name like games.example.com.";
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A small form: `commands(fields)` returns the line to run, or {problem} to show instead. */
function AddForm({label, run, clear, commands, button, children}) {
  const [message, setMessage] = useState("");
  return <form className="dw-form row" aria-label={label} onSubmit={event => {
    event.preventDefault();
    const form = event.currentTarget;
    const line = commands(Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, v.trim()])));
    setMessage(line.problem || "");
    clear();   // the answer to an earlier entry is no longer about this one
    if (!line.problem && run(line)) form.reset();
  }}>{children}<button>{button}</button><Why>{message}</Why></form>;
}

export function LoadBalancer({n, run, clear}) {
  useStore(S => S.clock?.t);
  const config = n.services?.balancer, live = cliState(n.name).balancer || [];
  const state = m => m?.healthy === true ? "Up" : m?.healthy === false ? "Down" : "Not checked yet";
  return <>
    <p className="dw-note">Web requests to this server's address (port 80) are passed on to the servers below. Each one is asked for its page every five seconds and gets no requests while it does not answer. An error page, such as 404, is still an answer.</p>
    {config ? <table className="dw-table" aria-label="Web servers in the pool"><thead><tr><th>Web server</th><th>State</th><th>Last test</th><th>In progress</th><th>Served</th><th/></tr></thead>
      <tbody>{config.pool.map(address => {
        const m = live.find(x => x.address === address);
        return <tr key={address}><td>{address}</td><td>{state(m)}</td><td>{m?.seen || "-"}</td><td>{m?.active || 0}</td><td>{m?.total || 0}</td>
          <td><button aria-label={`Remove ${address}`} onClick={() => run(`no balancer server ${address}`)}>Remove</button></td></tr>;
      })}</tbody></table> : <p>No web servers added.</p>}
    <AddForm clear={clear} label="Add a web server" run={run} button="Add server" commands={f => ADDRESS.test(f.address) ? `balancer server ${f.address}` : {problem: "Enter an IPv4 address like 10.0.0.3."}}>
      <label>Web server address<input name="address" size="15" spellCheck={false}/></label></AddForm>
    {config && <>
      <label className="dw-setting">Choose a server
        <select value={config.method || "round"} onChange={e => run(`balancer method ${e.target.value === "least" ? "least-connections" : "round-robin"}`)}>
          <option value="round">Each in turn (round robin)</option><option value="least">Fewest requests in progress</option></select></label>
      <label className="dw-check"><input type="checkbox" checked={!!config.sticky} onChange={e => run(e.target.checked ? "balancer sticky" : "no balancer sticky")}/> Keep each client on the same server</label>
      <button onClick={() => run("no balancer")}>Turn off the load balancer</button>
    </>}
  </>;
}

export function WebFilter({n, run, clear}) {
  useStore(S => S.clock?.t);
  const config = n.services?.filter;
  const requests = cliState(n.name).webLog || [];
  if (!config) return <>
    <p className="dw-note">A web filter is a web proxy that refuses the sites you list. It works for computers that use this server as their web proxy.</p>
    <button onClick={() => run("webfilter on")}>Turn on the web filter</button></>;
  const categories = Object.entries(config.categories || {});
  return <>
    <p className="dw-note">Computers that use this server as their web proxy (port 8080) cannot open blocked sites. A blocked site also blocks the names under it.</p>
    <button onClick={() => run("no webfilter")}>Turn off the web filter and clear its lists</button>

    <h4 className="dw-sub">Blocked sites</h4>
    {config.sites?.length ? <ul className="dw-list">{config.sites.map(site => <li key={site}>{site}{" "}
      <button aria-label={`Unblock ${site}`} onClick={() => run(`no webfilter block ${site}`)}>Remove</button></li>)}</ul> : <p>None.</p>}
    <AddForm clear={clear} label="Block a site" run={run} button="Block site" commands={f => notASite(f.site) ? {problem: notASite(f.site)} : `webfilter block ${f.site}`}>
      <label>Site<input name="site" spellCheck={false}/></label></AddForm>

    <h4 className="dw-sub">Categories</h4>
    {categories.map(([name, sites]) => <div key={name}>
      <label className="dw-check"><input type="checkbox" checked={!!config.blocked?.includes(name)} onChange={e => run(`${e.target.checked ? "" : "no "}webfilter block-category ${name}`)}/> Block {name}</label>
      <ul className="dw-list">{sites.map(site => <li key={site}>{site}{" "}
        <button aria-label={`Remove ${site} from ${name}`} onClick={() => run(`no webfilter category ${name} ${site}`)}>Remove</button></li>)}</ul>
    </div>)}
    <AddForm clear={clear} label="Add a site to a category" run={run} button="Add to category"
      commands={f => !/^[A-Za-z][\w-]*$/.test(f.category) ? {problem: "A category name is one word, like games."} : notASite(f.site) ? {problem: notASite(f.site)} : `webfilter category ${f.category} ${f.site}`}>
      <label>Category<input name="category" size="12" spellCheck={false}/></label><label>Site<input name="site" spellCheck={false}/></label></AddForm>

    <h4 className="dw-sub">Hours</h4>
    <p>{config.start ? `Blocking from ${config.start} to ${config.end}, by this server's clock.` : "Blocking all day."}{" "}
      {config.start && <button onClick={() => run("no webfilter hours")}>Block all day</button>}</p>
    <AddForm clear={clear} label="Blocking hours" run={run} button="Set hours"
      commands={f => TIME.test(f.start) && TIME.test(f.end) && f.start !== f.end ? `webfilter hours ${f.start} ${f.end}` : {problem: "Enter two different times like 08:00 and 15:00."}}>
      <label>From<input name="start" size="6" placeholder="08:00"/></label><label>To<input name="end" size="6" placeholder="15:00"/></label></AddForm>

    <h4 className="dw-sub">Requests</h4>
    {requests.length ? <table className="dw-table" aria-label="Web requests"><thead><tr><th>Time</th><th>Computer</th><th>Page</th><th>Result</th></tr></thead>
      <tbody>{requests.slice().reverse().map((r, i) => <tr key={i}><td>{new Date(r.time).toISOString().slice(11, 19)}</td><td>{r.client}</td><td>{r.site}{r.path}</td>
        <td>{r.reason ? "Blocked" : "Allowed"}</td></tr>)}</tbody></table> : <p>No requests yet.</p>}
  </>;
}
