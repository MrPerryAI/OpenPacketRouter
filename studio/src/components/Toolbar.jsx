import {saveMap, printMap} from "../mapPicture.js";
// The top bar: lab picker, open / save / share, autosave restore and the storm badge.
import {usePhone} from "../phone.js";
import {groupLabs} from "../labGroups.js";
import {ms} from "../constants.js";
import {useLayoutEffect, useRef, useState} from "react";
import {useStore, newBlankProject, chooseLab, openSpecFile, openActionsFile, saveSpec, saveYaml, saveActions,
  shareLink, openProjectFile, openDesktopProject, saveProject, answerReplacement, refreshAutosaves, restoreAutosave, discardDraft, undoDelete, setLabGrouping, set, answerPower} from "../store.js";

/** What one broadcast would do on the network as cabled now. */
function Storm({an}) {
  const s = an?.storm;
  if (!s || s.regime === "TREE") return null;
  const message = s.regime === "AMPLIFYING" ? `Broadcast storm: traffic doubles every ${ms(s.doublingTime)}`
    : s.regime === "DECAYING" ? "Loop: broadcast traffic fades" : "Loop: a broadcast keeps circulating";
  const tooltip = `Storm math: what one broadcast would do on this network as cabled now (a teaching model). ρ ${s.rho.toFixed(3)} · growth rate ${s.growthRate.toPrecision(3)} per second`;
  return <div id="storm" className={`storm ${s.regime}`} data-regime={s.regime} data-rho={s.rho} data-growth={s.growthRate}
    title={tooltip}>{message}</div>;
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

function ExportMenu() {
  const menu = useRef(null), summary = useRef(null);
  const close = () => {
    menu.current.open = false;
    summary.current.focus();
  };
  return <details className="export-menu" ref={menu} onKeyDown={e => {
    if (e.key !== "Escape" || !menu.current.open) return;
    e.preventDefault();
    e.stopPropagation();
    close();
  }}>
    <summary className="file" ref={summary}>Files</summary>
    <div className="export-files">
      <button id="saveMap" onClick={() => { close(); saveMap(); }}>Save map as picture (SVG)</button>
      <button id="printMap" onClick={() => { close(); printMap(); }}>Print map</button>
      <button id="saveSpec" type="button" onClick={() => { saveSpec(); close(); }}>Download network (JSON)</button>
      <button id="saveYaml" type="button" onClick={() => { saveYaml(); close(); }}>Download network (YAML)</button>
      <button id="saveActions" type="button" onClick={() => { saveActions(); close(); }}>Download actions (JSON)</button>
      <FileButton id="specFile" onFile={file => { close(); openSpecFile(file); }}>Open network file…</FileButton>
      <FileButton id="actionsFile" onFile={file => { close(); openActionsFile(file); }}>Open actions file…</FileButton>
      <button id="editChecks" type="button" onClick={() => { close(); set({editingChecks: true}); }}>Instructions and checks…</button>
    </div>
  </details>;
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
    {replacement ? <p id="projectDialogDescription">{[
      replacement.changes && "Changes since your last save will be lost.",
      replacement.editors.length > 0 && `Text in the Text Editor on ${replacement.editors.join(" and ")} is not saved and will be lost.`].filter(Boolean).join(" ")}</p> :
      autosaves.length ? <ul>{autosaves.map((entry, i) => <li key={`${entry.id}:${entry.time}:${i}`}>
        <button type="button" onClick={() => { restoreAutosave(entry); close(false); }}>
          {entry.label} · {entry.draft && <>Unfinished note{entry.preview && ` “${entry.preview}”`} · </>} {new Date(entry.time).toLocaleString()} · {entry.devices} {entry.devices === 1 ? "device" : "devices"}
        </button>
        {entry.draft && <button type="button" onClick={() => {
          if (window.confirm("Discard this unfinished note? This recovery copy will be lost.")) discardDraft(entry);
        }}>Discard</button>}
      </li>)}</ul> : <p>No autosaves are available.</p>}
    <button type="button" ref={cancel} onClick={() => close()}>Cancel</button>{" "}
    {replacement && <button type="button" onClick={() => close(true)}>{replacement.label}</button>}
  </dialog>;
}

/** Turning off a router or switch drops what was never written to its startup configuration: ask, and offer to write it. */
function PowerDialog({name}) {
  const dialog = useRef(null), cancel = useRef(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    element.showModal(); cancel.current.focus();
    return () => element.close();
  }, []);
  return <dialog ref={dialog} className="project-dialog" role="alertdialog" aria-labelledby="powerDialogTitle" aria-describedby="powerDialogText"
    onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); answerPower(); }}>
    <h2 id="powerDialogTitle">Turn off {name}?</h2>
    <p id="powerDialogText">{name} has changes that are not saved in its startup configuration. Turning it off without saving loses them.</p>
    <button type="button" ref={cancel} onClick={() => answerPower()}>Cancel</button>{" "}
    <button type="button" onClick={() => answerPower("save")}>Save and turn off</button>{" "}
    <button type="button" onClick={() => answerPower("discard")}>Turn off without saving</button>
  </dialog>;
}

export default function Toolbar() {
  const S = useStore(), phone = usePhone();
  const [showRecovery, setShowRecovery] = useState(false);
  const openRecovery = () => { refreshAutosaves(); setShowRecovery(true); };
  const files = <>
    <button id="newBlank" title="Start an empty project" onClick={newBlankProject}>New</button>
    <FileButton id="projectFile" buttonId="openProject" accept=".opr,.json,.yaml,.yml,application/json" onFile={openProjectFile}
      onOpen={typeof window.oprDesktop?.openProject === "function" ? openDesktopProject : undefined}>Open project…</FileButton>
    <button id="saveProject" disabled={!S.spec || S.savingProject} onClick={saveProject}>Save project</button>
    <div className="share-tools">
      <button id="share" title="Copy a link that opens this network and its actions" onClick={shareLink}>Share link</button>
      <ExportMenu />
    </div>
    <button id="restore" aria-haspopup="dialog" hidden={!S.autosaves.length} onClick={openRecovery}>Restore autosave…</button>
  </>;
  return <header className="bar">
    <h1>OpenPacketRouter <span>Studio</span></h1>
    <label>Lab <select id="examples" aria-label="Example lab" value={S.labValue} onChange={e => e.target.value !== "" && chooseLab(e.target.value)}>
      {groupLabs(S.examples, S.labGrouping, S.labSections).map(([g, list]) => <optgroup key={g} label={g}>{list.map(({e, i}) => <option key={e.id} value={String(i)}>{e.title}</option>)}</optgroup>)}
      <option value="" disabled hidden>(your file)</option>
    </select></label>
    {S.labSections.length > 0 && <label>Group by <select id="labGrouping" aria-label="Group labs by" value={S.labGrouping} onChange={e => setLabGrouping(e.target.value)}>
      <option value="course">Course and topic</option><option value="tasks">Task list</option>
    </select></label>}
    {phone ? <details className="project-menu"><summary>Project</summary><div className="project-files">{files}</div></details> : files}
    <span id="shareMsg" role="status">{S.shareMsg}</span>
    <span id="actionsMsg" role="status">{S.actionsMsg}</span>
    <span className="project-status" role="status">{[S.projectMsg, S.deleteMsg].filter(Boolean).join(" ")}</span>
    {S.undoDelete && <button type="button" aria-keyshortcuts="Control+Z Meta+Z" onClick={() => {
      if (undoDelete()) document.querySelector('[data-tool="delete"]')?.focus();
    }}>{S.undoDelete.button ?? "Undo delete"}</button>}
    {S.powerAsk && <PowerDialog name={S.powerAsk}/>}
    <Storm an={S.an} />
    {(showRecovery || S.replacement) && <ProjectDialog replacement={S.replacement} autosaves={S.autosaves}
      close={proceed => { setShowRecovery(false); if (S.replacement) answerReplacement(proceed); }} />}
  </header>;
}
