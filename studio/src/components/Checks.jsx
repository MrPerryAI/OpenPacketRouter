// Practice checks: "Check my work" for students, and the editor a teacher writes them in. Checks run on a copy of the network
// (cli/src/checks.js); they are stored in the project under `checks`. A project without checks shows nothing here.
import {useEffect, useLayoutEffect, useMemo, useRef, useState} from "react";
import {useStore, set, setChecks, specJson, cliState} from "../store.js";
import {CHECK_KINDS, MAX_CHECKS, checkProblem, portNames, mergeRows, runPracticeChecksSlowly} from "../../../cli/src/checks.js";
import {checkKey, cleanCheck, draftFields, moveCheck, errDisabledNow} from "../checkEdit.js";
import {radioLayout} from "../wireless.js";
import {renderInstructions} from "../guide.js";
import {inlineCode} from "../inline-code.js";

const STATE = {done: "Done", no: "Not yet", wait: "Settling", broken: "Cannot run"};
/** Run `checks` on a copy of the network as it is now (unplugged cables included). */
async function tryOnCopy(S, checks) {
  const spec = {...JSON.parse(specJson()), checks}, options = {cut: new Set(S.cut), layout: radioLayout(S.pos)};
  // A single check can run thousands of events before yielding. Keep the copy off the UI thread.
  let worker;
  try {
    worker = new Worker(new URL("../checks.worker.js", import.meta.url), {type: "module"});
    return await new Promise((resolve, reject) => {
      worker.onmessage = e => resolve(e.data);
      worker.onerror = e => { e.preventDefault(); reject(e.error); };
      worker.onmessageerror = reject;
      worker.postMessage({spec, options});
    });
  } catch {
    // Some offline hosts cannot load a module worker.
    return runPracticeChecksSlowly(spec, options);
  } finally {
    worker?.terminate();
  }
}

function Result({result}) {
  return <>
    <span className="check-state">{STATE[result.status]}</span>
    {result.seen && <span className="check-seen">{result.seen}</span>}
  </>;
}

export function Checks() {
  const S = useStore(), list = S.spec?.checks;
  const [run, setRun] = useState(null), [busy, setBusy] = useState(false);
  const listText = useMemo(() => JSON.stringify(list), [list]);   // the page redraws with every tick of the clock
  if (list === undefined || (Array.isArray(list) && !list.length)) return null;
  // Results belong to the project and the list they were run for.
  const key = `${S.project} ${listText}`;
  const current = run?.key === key ? run : null;
  const changed = current && (current.spec !== S.spec || current.cut !== S.cut);
  const rows = mergeRows(Array.isArray(list) ? list : [], current?.results ?? (Array.isArray(list) ? list.slice(0, MAX_CHECKS).map((c, i) => ({
    text: typeof c?.text === "string" && c.text ? c.text.slice(0, 200) : `Check ${i + 1}`, hint: typeof c?.hint === "string" ? c.hint.slice(0, 500) : "",
  })) : []));
  const check = async () => {
    if (busy) return;
    setBusy(true);
    const about = {key, spec: S.spec, cut: S.cut};
    try { setRun({...about, results: await tryOnCopy(S, list)}); }
    catch { setRun({...about, results: [{text: "Checks", hint: "", status: "broken", seen: "The checks could not be run on this network."}]}); }
    finally { setBusy(false); }
  };
  const message = busy ? "Checking a copy of your network…" : !current ? ""
    : changed ? "The network has changed since this check."
      : current.results.every(r => r.status === "done") ? "All checks pass." : "Some are not done yet.";
  // The copy starts from the settings, so what has happened in the running network since is not in it.
  const disabled = current && !changed && S.spec ? errDisabledNow(S.spec.nodes, cliState) : [];
  return <section id="checks" aria-labelledby="checksHead">
    <h2 id="checksHead">Checks</h2>
    <div className="check-actions">
      <button id="checkRun" type="button" aria-disabled={busy || undefined} onClick={check}>Check my work</button>
      <button id="checkEdit" type="button" onClick={() => set({editingChecks: true})}>Edit checks</button>
    </div>
    <p className="hint" id="checkStatus" role="status">{message}</p>
    {current && <p className="hint" id="checkScope">These results are for your current settings, with every device freshly started.
      {disabled.length > 0 && ` Err-disabled in your network now: ${disabled.join(", ")}.`}</p>}
    <ol className={`check-list${changed ? " stale" : ""}`}>{rows.map((r, i) => <li key={`${current ? "r" : "c"}${i}`} data-status={r.status}>
      <span className="check-text">{r.text}</span>
      {r.status && <Result result={r} />}
      {r.hint && <details><summary>Hint</summary><p>{inlineCode(r.hint).map((part, n) => typeof part === "string" ? part : <code key={n}>{part.code}</code>)}</p></details>}
    </li>)}</ol>
  </section>;
}

// ---------------------------------------------------------------- the editor

function Field({field, draft, spec, id, change}) {
  const value = draft[field.key];
  const label = field.optional ? `${field.label} (optional)` : field.label;
  const put = v => change({[field.key]: v});
  if (field.type === "flag") return <label className="check-flag"><input type="checkbox" checked={value === true} onChange={e => put(e.target.checked)} /> {field.label}</label>;
  if (field.type === "reach") return <label>{field.label}<select value={value === false ? "no" : "yes"} onChange={e => put(e.target.value === "yes")}>
    <option value="yes">Must work</option><option value="no">Must fail</option>
  </select></label>;
  if (field.type === "choice" || field.type === "device") {
    const options = field.type === "choice" ? field.options : spec.nodes.map(n => n.name);
    return <label>{label}<select value={value ?? ""} onChange={e => put(e.target.value)}>
      {field.type === "device" && <option value="">Choose a device</option>}
      {value && !options.includes(value) && <option value={value}>{value}</option>}
      {options.map(o => <option key={o} value={o}>{o ? field.format?.(o) ?? o : "Any"}</option>)}
    </select></label>;
  }
  const suggestions = field.type === "port" ? portNames(spec, draft.device) : field.key === "to" ? spec.nodes.map(n => n.name) : null;
  return <label>{label}<input value={value ?? ""} inputMode={field.decimal ? "decimal" : field.type === "number" ? "numeric" : undefined} list={suggestions ? `${id}-${field.key}` : undefined} onChange={e => put(e.target.value)} />
    {suggestions && <datalist id={`${id}-${field.key}`}>{suggestions.map(o => <option key={o} value={o} />)}</datalist>}
  </label>;
}

/** The fields of a kind that start with a value: the first choice of a list that needs one. */
const starting = type => Object.fromEntries((CHECK_KINDS[type]?.fields ?? []).filter(f => f.type === "choice").map(f => [f.key, f.options[0]]));
let nextId = 0;
const draftOf = check => ({...draftFields(check), id: ++nextId});

function Suggestions({S, drafts, room, append}) {
  const worker = useRef(null);
  const [busy, working] = useState(false), [candidates, offer] = useState(null);
  const [message, report] = useState("");
  useEffect(() => () => worker.current?.terminate(), []);
  const cancel = () => {
    worker.current?.terminate();
    worker.current = null;
    working(false);
    offer(null);
    report("");
  };
  const suggest = () => {
    offer(null);
    working(true);
    report("Trying checks on a copy of the network…");
    const failed = () => { cancel(); report("Could not suggest checks for this network."); };
    try {
      const w = new Worker(new URL("../checks.worker.js", import.meta.url), {type: "module"});
      worker.current = w;
      w.onmessage = ({data}) => {
        if (w !== worker.current) return;
        cancel();
        const fresh = data.filter(check => !existing.has(checkKey(check)));
        offer(fresh.map(check => ({check, tick: fresh.length <= 20 && check.type === "ping"})));
      };
      w.onerror = w.onmessageerror = failed;
      w.postMessage({suggest: true, spec: JSON.parse(specJson()), options: {cut: new Set(S.cut), layout: radioLayout(S.pos)}});
    } catch { failed(); }
  };
  const existing = new Set(drafts.map(checkKey));
  const offers = candidates?.filter(o => !existing.has(checkKey(o.check)));
  const count = offers?.length;
  const status = !offers ? message : !count ? (candidates.length || drafts.length ? "No new checks found." : "No checks found.")
    : count === 1 ? "1 check suggested." : `${count} checks suggested.`;
  const selected = offers?.filter(o => o.tick) ?? [];
  return <div className="suggestions">
    {busy || count ? <button type="button" onClick={cancel}>Cancel suggestions</button>
      : <button type="button" disabled={!room} onClick={suggest}>Suggest checks</button>}
    <span role="status">{status}{selected.length > room && ` Choose up to ${room} more checks.`}</span>
    {!!count && <>
      {offers.map(({check, tick}) => <label key={check.text}>
        <input type="checkbox" checked={tick} onChange={() => offer(candidates.map(o => o.check === check ? {...o, tick: !tick} : o))} />
        {check.text}
      </label>)}
      <button type="button" disabled={!selected.length || selected.length > room} onClick={() => {
        append(selected.map(o => draftOf(o.check)));
        cancel();
      }}>Add selected</button>
    </>}
  </div>;
}

function Editor({S}) {
  const dialog = useRef(null), focus = useRef(null);
  const initial = typeof S.spec.instructions === "string" ? S.spec.instructions : "";
  const [instructions, write] = useState(initial);
  const preview = useMemo(() => renderInstructions(instructions, S.spec.nodes), [instructions, S.spec.nodes]);
  const saved = Array.isArray(S.spec.checks) ? S.spec.checks.slice(0, MAX_CHECKS) : [];
  const [drafts, setDrafts] = useState(() => saved.map(draftOf));
  const [open, setOpen] = useState(() => new Set());
  const [results, setResults] = useState({}), [message, setMessage] = useState(""), [busy, setBusy] = useState(false);
  const [started] = useState(() => JSON.stringify(saved.map(c => cleanCheck(draftFields(c)))));
  useLayoutEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => {
    if (!focus.current) return;
    for (const selector of focus.current) {
      const target = dialog.current.querySelector(selector);
      if (target && !target.disabled) { target.focus(); break; }
    }
    focus.current = null;
  });
  const close = () => {
    set({editingChecks: false});
    requestAnimationFrame(() => document.getElementById("checkEdit")?.focus());
  };
  const stored = () => drafts.map(({id, ...d}) => cleanCheck(d));
  const change = (id, patch) => {
    setDrafts(list => list.map(d => d.id !== id ? d : patch.type ? {id, type: patch.type, text: d.text, hint: d.hint, quiet: d.quiet, ...starting(patch.type)} : {...d, ...patch}));
    setResults(({[id]: _, ...rest}) => rest);
    setMessage("");
  };
  const add = () => {
    const draft = draftOf({type: "ping", text: "", hint: ""});
    setDrafts(list => [...list, draft]);
    setOpen(o => new Set(o).add(draft.id));
    focus.current = [`[data-check="${draft.id}"] input`];
    setMessage("");
  };
  const move = (i, by) => {
    const id = drafts[i].id, at = `[data-check="${id}"]`;
    setDrafts(list => moveCheck(list, i, by));
    focus.current = [`${at} [data-move="${by}"]`, `${at} [data-move="${-by}"]`];
    setMessage(`Moved to place ${i + by + 1} of ${drafts.length}.`);
  };
  const remove = i => {
    const rest = drafts.filter((_, k) => k !== i), next = rest[Math.min(i, rest.length - 1)];
    setDrafts(rest);
    focus.current = next ? [`[data-check="${next.id}"] summary`] : ["#checkAdd"];
    setMessage("Check removed.");
  };
  /** The first draft that could not run, opened and named. */
  const problem = list => {
    const at = list.findIndex(c => checkProblem(c, S.spec));
    if (at < 0) return false;
    setOpen(o => new Set(o).add(drafts[at].id));
    setMessage(`Check ${at + 1}: ${checkProblem(list[at], S.spec)}`);
    return true;
  };
  const tryAll = async () => {
    if (busy || !drafts.length) return;
    setBusy(true); setMessage("Checking a copy of the network…");
    const ids = drafts.map(d => d.id);
    try {
      const list = await tryOnCopy(S, stored());
      setResults(Object.fromEntries(ids.map((id, i) => [id, list[i]])));
      const done = list.every(r => r.status === "done");
      setMessage(done ? "All of them pass on this network now." : "Some do not pass on this network now.");
    } catch { setMessage("The checks could not be run on this network."); }
    finally { setBusy(false); }
  };
  const save = e => {
    e.preventDefault();
    const list = stored();
    if (problem(list)) return;
    if ([...instructions].length > 20000) return setMessage("Keep instructions within 20,000 characters.");
    setChecks(list, instructions);
    close();
  };
  const unsaved = instructions !== initial || JSON.stringify(stored()) !== started;
  return <dialog ref={dialog} data-unsaved={unsaved ? "Changes to the instructions and checks are" : undefined} className="project-dialog check-editor" aria-labelledby="checkEditorTitle" onKeyDown={e => e.stopPropagation()}
    onClose={() => { if (!dialog.current?.open) close(); }} onCancel={e => {
      e.preventDefault();
      if (!dialog.current.querySelector(".suggestions input:checked") && !unsaved) close(); else setMessage("Choose Save, or Cancel to discard your changes.");
    }}>
    <h2 id="checkEditorTitle">Instructions and checks</h2>
    <form onSubmit={save}>
      {S.labValue && <p className="hint">This lab keeps its built-in guide. Open the saved project file to see your instructions.</p>}
      <label>Instructions<textarea rows={5} value={instructions} onChange={e => write(e.target.value)} /></label>
      {instructions && <section><h3>Preview</h3><div className="guide" inert="" dangerouslySetInnerHTML={{__html: preview}} /></section>}
      <h3>Checks</h3>
      <Suggestions S={S} drafts={drafts} room={MAX_CHECKS - drafts.length} append={items => {
        setDrafts(list => [...list, ...items]);
        focus.current = [`[data-check="${items[0].id}"] summary`];
        setMessage("");
      }} />
      {!drafts.length && <p className="hint">No checks yet.</p>}
      <ol>{drafts.map((d, i) => <li key={d.id} data-check={d.id}>
        <details open={open.has(d.id)} onToggle={e => { const now = e.currentTarget.open; setOpen(o => { if (o.has(d.id) === now) return o; const n = new Set(o); if (now) n.add(d.id); else n.delete(d.id); return n; }); }}>
          <summary>{i + 1}. {d.text || "New check"}</summary>
          <div className="check-fields">
            <label>Sentence the student reads<input value={d.text ?? ""} maxLength={200} onChange={e => change(d.id, {text: e.target.value})} /></label>
            <label>Kind<select value={Object.hasOwn(CHECK_KINDS, d.type) ? d.type : ""} onChange={e => change(d.id, {type: e.target.value})}>
              {!Object.hasOwn(CHECK_KINDS, d.type) && <option value="">Choose a kind</option>}
              {Object.entries(CHECK_KINDS).map(([type, k]) => <option key={type} value={type}>{k.label}</option>)}
            </select></label>
            {Object.hasOwn(CHECK_KINDS, d.type) && CHECK_KINDS[d.type].fields.map(f => <Field key={`${d.type}-${f.key}`} field={f} draft={d} spec={S.spec} id={`check${d.id}`} change={patch => change(d.id, patch)} />)}
            <label>Hint (optional)<input value={d.hint ?? ""} maxLength={500} onChange={e => change(d.id, {hint: e.target.value})} /></label>
            <label className="check-flag"><input type="checkbox" checked={d.quiet === true} onChange={e => change(d.id, {quiet: e.target.checked})} /> Show only whether it is done. Checks with the same sentence make one line.</label>
          </div>
        </details>
        {results[d.id] && <p className="check-tried" data-status={results[d.id].status}><Result result={results[d.id]} /></p>}
        <div className="check-order">
          <button type="button" data-move="-1" disabled={i === 0} aria-label={`Move check ${i + 1} up`} onClick={() => move(i, -1)}>Move up</button>
          <button type="button" data-move="1" disabled={i === drafts.length - 1} aria-label={`Move check ${i + 1} down`} onClick={() => move(i, 1)}>Move down</button>
          <button type="button" aria-label={`Remove check ${i + 1}`} onClick={() => remove(i)}>Remove</button>
        </div>
      </li>)}</ol>
      <div className="check-foot">
        <p className="hint" role="status">{message}</p>
        <button type="button" id="checkAdd" disabled={drafts.length >= MAX_CHECKS} onClick={add}>Add check</button>
        <button type="button" id="checkTry" disabled={!drafts.length} onClick={tryAll}>Try checks</button>
        <span className="check-end">
          <button type="button" id="checkCancel" onClick={close}>Cancel</button>
          <button type="submit" id="checkSave">Save</button>
        </span>
      </div>
    </form>
  </dialog>;
}

export function CheckEditor() {
  const S = useStore();
  return S.editingChecks && S.spec ? <Editor key={S.project} S={S} /> : null;
}
