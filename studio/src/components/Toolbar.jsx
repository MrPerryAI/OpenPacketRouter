// The top bar: lab picker, open / save / share, autosave restore and the storm badge.
import {groupLabs} from "../labGroups.js";
import {useEffect, useLayoutEffect, useRef, useState} from "react";
import {useStore, newBlankProject, chooseLab, openSpecFile, openActionsFile, saveSpec, saveYaml, saveActions,
  shareLink, openProjectFile, openDesktopProject, saveProject, answerReplacement, refreshAutosaves, restoreAutosave, undoDelete} from "../store.js";

const label = {TREE: "No loop", CIRCULATING: "Loop: broadcasts circulate", AMPLIFYING: "Broadcast storm", DECAYING: "Loop, decaying"};
const ms = t => `${(t * 1000).toFixed(t < 0.01 ? 3 : 1)} ms`;

/** The engine's storm math on the network as cabled now: no loop, circulating, or a storm with its growth rate (a teaching model). */
function Storm({an}) {
  const s = an && an.storm;
  if (!s) return <div id="storm" className="storm" title="Storm math: what one broadcast would do on this network as cabled now (a teaching model)" />;
  const detail = s.regime === "AMPLIFYING" ? `ρ ${s.rho.toFixed(3)} · grows ×e every ${ms(1 / s.growthRate)} · doubles every ${ms(s.doublingTime)}`
    : s.regime === "TREE" ? "ρ 0: every broadcast dies out" : `ρ ${s.rho.toFixed(3)} · growth rate 0`;
  return <div id="storm" className={`storm ${s.regime}`} data-regime={s.regime} data-rho={s.rho} data-growth={s.growthRate}
    title="Storm math: what one broadcast would do on this network as cabled now (a teaching model)">{label[s.regime] || s.regime}<small>{detail}</small></div>;
}

function FileButton({id, buttonId, children, onFile, onOpen, accept = ".json,.yaml,.yml,application/json"}) {
  const input = useRef(null);
  return <>
    <button id={buttonId} type="button" onClick={() => onOpen ? onOpen() : input.current.click()}>{children}</button>
    <input ref={input} hidden type="file" id={id} accept={accept} onChange={e => {
      const file = e.target.files[0];
      if (file) onFile(file);
      e.target.value = "";
    }} />
  </>;
}

function ProjectDialog({replacement, autosaves, close}) {
  const dialog = useRef(null), cancel = useRef(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);
  useLayoutEffect(() => { cancel.current.focus(); }, [replacement]);

  return <dialog ref={dialog} className="project-dialog" role={replacement ? "alertdialog" : "dialog"}
    aria-labelledby="projectDialogTitle" aria-describedby={replacement ? "projectDialogDescription" : undefined}
    onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); close(); }}>
    <h2 id="projectDialogTitle">{replacement ? "Replace unsaved project?" : "Restore autosave"}</h2>
    {replacement ? <p id="projectDialogDescription">The current project has unsaved changes. Continuing replaces it.</p> :
      autosaves.length ? <ul>{autosaves.map((entry, i) => <li key={`${entry.id}:${entry.time}:${i}`}>
        <button type="button" onClick={() => { restoreAutosave(entry); close(false); }}>
          {entry.label} · {new Date(entry.time).toLocaleString()} · {entry.devices} {entry.devices === 1 ? "device" : "devices"}
        </button>
      </li>)}</ul> : <p>No autosaves are available.</p>}
    <button type="button" ref={cancel} onClick={() => close()}>Cancel</button>{" "}
    {replacement && <button type="button" onClick={() => close(true)}>{replacement.label}</button>}
  </dialog>;
}

/** True on phone widths, where the project buttons fold into one "Project" menu so the map starts near the top. */
function usePhone() {
  const [phone, setPhone] = useState(() => matchMedia("(max-width: 700px)").matches);
  useEffect(() => { const m = matchMedia("(max-width: 700px)"), on = () => setPhone(m.matches); m.addEventListener("change", on); return () => m.removeEventListener("change", on); }, []);
  return phone;
}

export default function Toolbar() {
  const S = useStore(), phone = usePhone();
  const [showRecovery, setShowRecovery] = useState(false);
  const openRecovery = () => { refreshAutosaves(); setShowRecovery(true); };
  const files = <>
    <button id="newBlank" title="Start an empty project: no devices, no cables" onClick={newBlankProject}>New blank</button>
    <FileButton id="projectFile" buttonId="openProject" accept=".opr,.json,.yaml,.yml,application/json" onFile={openProjectFile}
      onOpen={typeof window.oprDesktop?.openProject === "function" ? openDesktopProject : undefined}>Open project…</FileButton>
    <button id="saveProject" disabled={!S.spec || S.savingProject} onClick={saveProject}>Save project</button>
    <button id="restore" aria-haspopup="dialog" hidden={!S.autosaves.length} onClick={openRecovery}>Restore autosave…</button>
    <FileButton id="specFile" onFile={openSpecFile}>Open spec…</FileButton>
    <button id="saveSpec" title="Download this network as spec JSON" onClick={saveSpec}>Save spec</button>
    <button id="saveYaml" title="Download this network as spec YAML" onClick={saveYaml}>Save YAML</button>
    <button id="saveActions" title="Download the actions as JSON" onClick={saveActions}>Save actions</button>
    <button id="share" title="Copy a link that opens this network and its actions (no server involved)" onClick={shareLink}>Share link</button>
    <FileButton id="actionsFile" onFile={openActionsFile}>Open actions…</FileButton>
  </>;
  return <header className="bar">
    <h1>OpenPacketRouter <span>Studio</span></h1>
    <label>Lab <select id="examples" aria-label="Example lab" value={S.labValue} onChange={e => e.target.value !== "" && chooseLab(e.target.value)}>
      {groupLabs(S.examples).map(([g, list]) => <optgroup key={g} label={g}>{list.map(({e, i}) => <option key={e.id} value={String(i)}>{e.title}</option>)}</optgroup>)}
      <option value="" disabled hidden>(your file)</option>
    </select></label>
    {phone ? <details className="project-menu"><summary>Project</summary><div className="project-files">{files}</div></details> : files}
    <span id="shareMsg" role="status">{S.shareMsg}</span>
    <span id="actionsMsg" role="status">{S.actionsMsg}</span>
    <span className="project-status" role="status">{[S.projectMsg, S.deleteMsg].filter(Boolean).join(" ")}</span>
    {S.undoDelete && <button type="button" aria-keyshortcuts="Control+Z Meta+Z" onClick={() => {
      if (undoDelete()) document.querySelector('[data-tool="delete"]')?.focus();
    }}>Undo delete</button>}
    <Storm an={S.an} />
    {(showRecovery || S.replacement) && <ProjectDialog replacement={S.replacement} autosaves={S.autosaves}
      close={proceed => { setShowRecovery(false); if (S.replacement) answerReplacement(proceed); }} />}
  </header>;
}
