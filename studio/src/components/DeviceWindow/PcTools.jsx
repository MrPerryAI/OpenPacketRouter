// A computer's text editor and MIB browser. The files are the ones `dir` lists; the MIB browser asks the same SNMP agent `snmpget` does.
import {useId, useRef, useState} from "react";
import {GROUPS, OID, oidName, toOid} from "../../../../engine/src/snmp.js";
import {validFileName} from "../../../../engine/src/files.js";
import {pcFilesOf, savePcFile, deletePcFile, runDeviceAction} from "../../store.js";

export function TextEditor({n}) {
  const files = pcFilesOf(n.name), names = Object.keys(files).sort();
  const [open, setOpen] = useState(""), [name, setName] = useState(""), [text, setText] = useState(""), [saved, setSaved] = useState({name: "", text: ""});
  const [message, setMessage] = useState({text: "", bad: false}), box = useRef(null);
  const changed = text !== saved.text || name !== saved.name;
  // The open file is no longer what was read: the prompt, FTP or Undo wrote, renamed or deleted it. The student chooses; nothing is overwritten first.
  const stale = !open || files[open] === saved.text ? "" : Object.hasOwn(files, open) ? "changed" : "gone";
  const unsaved = text !== saved.text;   // closing the window or the page asks before this is lost
  const keep = () => {
    if (stale === "gone") { setOpen(""); setSaved({name: "", text: ""}); }
    else setSaved({name: open, text: files[open]});
    setMessage({text: "", bad: false});
  };
  const choose = answer => { answer(); box.current.focus(); };   // the buttons go away with the notice, so the keyboard moves on to the text
  const show = (next, file) => { setOpen(next); setName(next); setText(file); setSaved({name: next, text: file}); setMessage({text: "", bad: false}); };
  const pick = next => {
    if (changed && !window.confirm("Discard the changes that are not saved?")) return;
    if (next && typeof files[next] !== "string") return setMessage({text: `${next} is not a text file.`, bad: true});
    show(next, next ? files[next] : "");
  };
  const save = event => {
    event.preventDefault();
    const to = name.trim();
    if (stale && to === open) return setMessage({text: "Choose what to do about the change above, then save.", bad: true});
    if (!validFileName(to)) return setMessage({text: "A file name has letters, numbers, dots, dashes or underscores, and no spaces.", bad: true});
    if (to !== open && Object.hasOwn(files, to) && !window.confirm(`Replace the file called ${to}?`)) return;
    const problem = savePcFile(n.name, to, text);
    if (problem) return setMessage({text: problem, bad: true});
    show(to, text);
    setMessage({text: `Saved ${to}.`, bad: false});
  };
  const remove = () => {
    if (stale) return setMessage({text: "Choose what to do about the change above, then delete.", bad: true});
    if (!window.confirm(`Delete ${open}?`)) return;
    const problem = deletePcFile(n.name, open);
    if (problem) return setMessage({text: problem, bad: true});
    show("", "");
    setMessage({text: `Deleted ${open}.`, bad: false});
  };
  return <>
    <h3>Text Editor</h3>
    {stale && <div role="alert" className="dw-note">
      <p>{stale === "changed" ? `${open} changed after you opened it.` : `${open} was deleted or renamed after you opened it.`}</p>
      <div className="dw-actions">
        {stale === "changed" && typeof files[open] === "string" && <button type="button" onClick={() => choose(() => show(open, files[open]))}>Load the new text</button>}
        <button type="button" onClick={() => choose(keep)}>Keep my text</button>
        {stale === "gone" && <button type="button" onClick={() => choose(() => show("", ""))}>Discard my text</button>}
      </div>
    </div>}
    <form className="dw-form dw-stack" aria-label="Text file" data-unsaved={unsaved ? `Text in the Text Editor on ${n.name} is` : undefined} onSubmit={save}>
      <label>Open<select value={Object.hasOwn(files, open) ? open : ""} onChange={e => pick(e.target.value)}>
        <option value="">New file</option>{names.map(f => <option key={f}>{f}</option>)}</select></label>
      <label>Save as<input value={name} onChange={e => setName(e.target.value)} placeholder="notes.txt" spellCheck={false} autoComplete="off"/></label>
      <label>Text<textarea ref={box} rows="8" value={text} onChange={e => setText(e.target.value)}/></label>
      <div className="dw-actions"><button>Save</button>{Object.hasOwn(files, open) && <button type="button" onClick={remove}>Delete</button>}</div>
    </form>
    <p role="status" className={message.bad ? "bad" : ""}>{message.text}</p>
  </>;
}

// The objects the simulator's agents answer: the system group, and the interface table with one row for each port.
const TREE = ["system", "interfaces"].map(group => ({group, objects: Object.entries(OID).filter(([, oid]) => oid.startsWith(GROUPS[group] + "."))
  .map(([name]) => ({name, table: OID[name].startsWith(GROUPS.interfaces + ".2.")}))}));

export function MibBrowser({n}) {
  const [agent, setAgent] = useState(""), [community, setCommunity] = useState(""), [oid, setOid] = useState("sysDescr.0");
  const [rows, setRows] = useState([]), [message, setMessage] = useState({text: "", bad: false});
  const hint = useId();
  const ask = next => {
    const dst = agent.trim(), name = oid.trim();
    const problem = !/^\d{1,3}(\.\d{1,3}){3}$/.test(dst) ? "Enter the agent's IPv4 address, like 10.0.0.1."
      : !community.trim() ? "Enter the community name set on the agent." : !toOid(name) ? "Choose an object from the list, or type a name such as sysName.0." : "";
    if (problem) return setMessage({text: problem, bad: true});
    let r;
    try { r = runDeviceAction(n.name, {do: "snmp", dst, community: community.trim(), oid: name, ...(next ? {next: true} : {})}); }
    catch (e) { r = {ok: false, error: e.message}; }
    if (!r.ok) return setMessage({text: r.error, bad: true});
    const got = r.bindings[0];
    if (!got) return setMessage({text: `There are no more objects after ${name}.`, bad: false});
    setRows(old => [{...got, at: old.length}, ...old].slice(0, 50));
    if (next) setOid(got.name);   // pressing Get next again walks on
    setMessage({text: `${got.name} = ${value(got)}`, bad: false});
  };
  const value = b => /^if(Admin|Oper)Status\./.test(b.name) ? `${b.value === 1 ? "up" : "down"} (${b.value})` : String(b.value ?? "");
  return <>
    <h3>MIB Browser</h3>
    <form className="dw-form dw-stack" aria-label="SNMP request" onSubmit={e => { e.preventDefault(); ask(false); }}>
      <label>Agent address<input value={agent} onChange={e => setAgent(e.target.value)} placeholder="10.0.0.1" spellCheck={false}/></label>
      <label>Community<input value={community} onChange={e => setCommunity(e.target.value)} autoComplete="off" spellCheck={false}/></label>
      <label>Object<input value={oid} onChange={e => setOid(e.target.value)} spellCheck={false} aria-describedby={hint}/></label>
      <small id={hint}>{toOid(oid.trim()) ? `${oidName(toOid(oid.trim()))} is ${toOid(oid.trim())}` : "A name or a number"}</small>
      <div className="dw-actions"><button>Get</button><button type="button" onClick={() => ask(true)}>Get next</button></div>
    </form>
    <p role="status" className={message.bad ? "bad" : ""}>{message.text}</p>
    <div className="mib-tree" role="group" aria-label="Objects">{TREE.map(({group, objects}) => <details key={group}>
      <summary>{group}</summary>
      <ul>{objects.map(o => <li key={o.name}><button type="button" aria-pressed={oid === `${o.name}.${o.table ? 1 : 0}`}
        onClick={() => setOid(`${o.name}.${o.table ? 1 : 0}`)}>{o.name}</button></li>)}</ul>
      {group === "interfaces" && <p className="dw-note">The number after an interface object is the port: change .1 to .2 for the second port.</p>}
    </details>)}</div>
    {rows.length > 0 && <div className="dw-table-scroll"><table className="dw-table" aria-label="Answers"><thead><tr><th>Object</th><th>Value</th></tr></thead>
      <tbody>{rows.map(r => <tr key={r.at}><td><code>{r.name}</code></td><td>{value(r)}</td></tr>)}</tbody></table></div>}
  </>;
}
