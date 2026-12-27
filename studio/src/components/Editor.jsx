import {isPlainBox} from "../../../engine/src/models.js";
// Topology editor: the palette above the map (add / cable / delete) and the per-device edit form used by the device panel.
import {Fragment, useEffect, useId, useRef, useState} from "react";
import {useStore, getState, armPlace, placeDevice, addHomeRouter, setDeviceModel, setTool, toolHint, editField, deleteNode, showErrors, addAnnotationInView, undoLast, redoLast, addWall} from "../store.js";
import {MAX_ITEMS} from "../annotations.js";
import {usePhone} from "../phone.js";
import {cabledPorts} from "../editor.js";
import {CablePalette} from "./Cables.jsx";
import {MODELS, modelNames} from "../../../engine/src/models.js";
import {portVlan} from "../vlanview.js";
import {furtherOf} from "../further-address.js";
import {LINUX_BRIDGE} from "../constants.js";

/** Undo and Redo: beside Select and Delete, or on a phone with the map's own buttons, so that the map stays on the first screen. */
export function HistoryButtons() {
  const S = useStore();
  return <>
    <button type="button" data-history="undo" disabled={!S.noteUndo.length && !S.past.length} title="Undo the last change (Ctrl+Z)" onClick={undoLast}>Undo</button>
    <button type="button" data-history="redo" disabled={!S.noteRedo.length && !S.future.length} title="Redo (Ctrl+Y)" onClick={redoLast}>Redo</button>
  </>;
}

const COURSE_ROUTERS = ["R4321", "R4331", "R1941", "R2911"];

export function Toolbar() {
  const S = useStore();
  const [addOpen, setAddOpen] = useState(false), addToggle = useRef(null);
  const [iot, setIot] = useState("IOT-LAMP"), [radio, setRadio] = useState(false);
  const phone = usePhone();
  const closeAdd = () => {
    setAddOpen(false);
    if (addToggle.current.getClientRects().length) addToggle.current.focus();
  };
  const tool = (t, title, label) => <button data-tool={t} className={S.tool === t ? "on" : ""} aria-pressed={S.tool === t} title={title} onClick={() => setTool(t)}>{label}</button>;
  const add = (event, kind, model, wireless) => {
    if (!S.spec) return;
    armPlace(kind, model, wireless);
    if (addOpen) closeAdd();
    // Native keyboard and assistive-technology activation sends a click without a click count.
    if (event.detail === 0) placeDevice();
  };
  // On a phone the notes fold away with the devices, so that the map stays on the first screen.
  const notes = <span className="note-tools" role="group" aria-label="Notes and boxes">
    {[["note", "Note", "Add a text note to the map"], ["box", "Box", "Add a box to the map, to group devices"]].map(([type, label, title]) =>
      <button key={type} type="button" data-annotate={type} disabled={!S.spec || S.annotations.length >= MAX_ITEMS} title={S.annotations.length >= MAX_ITEMS ? `The map holds at most ${MAX_ITEMS} notes and boxes` : title} onClick={() => { if (addOpen) closeAdd(); addAnnotationInView(type); }}>+ {label}</button>)}
  </span>;
  return <div id="tools" className="tools" role="toolbar" aria-label="Topology editor">
    <div className="device-tools" onKeyDown={e => {
      if (e.key === "Escape" && addOpen && addToggle.current.getClientRects().length) {
        e.preventDefault();
        closeAdd();
      }
    }}>
      <button type="button" className="add-toggle" ref={addToggle} aria-expanded={addOpen} aria-controls="add-tools"
        onClick={() => setAddOpen(open => !open)}>Add device</button>
      <div id="add-tools" className="tool-group add-tools" role="group" aria-label="Add devices">
        {[["switch", "Switch"], ["router", "Router"], ["host", "Host"], ["server", "Server"], ["hub", "Hub"],
          ["modem", "Modem"],
          ["cloud", "Provider"]].map(([kind, label]) => <span className="add-group" key={kind}>
          <button data-add={kind} aria-describedby="placement-help" className={S.tool === "place" && S.placing?.kind === kind && S.placing?.model !== "IP-PHONE" && !MODELS[S.placing?.model]?.iot ? "on" : ""} onClick={e => add(e, kind)}>+ {label}</button>
          <select className="model-menu" data-model={kind} aria-label={`${label} model`} title={`Which ${label.toLowerCase()} the + ${label} button adds: its model decides the ports${kind === "switch" ? `. ${LINUX_BRIDGE.label}: ${LINUX_BRIDGE.about}` : ""}`} value={S.models[kind]} onChange={e => setDeviceModel(kind, e.target.value)}>
            {modelNames(kind).filter(m => !MODELS[m].phone && !MODELS[m].iot).map(m => m === "R4321" ? <optgroup key={m} label="Course">{COURSE_ROUTERS.map(c => <option key={c} value={c}>{c}</option>)}</optgroup> : COURSE_ROUTERS.includes(m) ? null : <option key={m} value={m}>{m}</option>)}
            {!isPlainBox(kind) && <option value="" title={kind === "switch" ? `${LINUX_BRIDGE.label}. ${LINUX_BRIDGE.about}` : undefined}>{kind === "switch" ? LINUX_BRIDGE.short : "Generic"}</option>}
          </select></span>)}
        <button data-add="homerouter" aria-describedby="placement-help" onClick={() => addHomeRouter()}>+ Home router</button>
        <button data-add="phone" aria-describedby="placement-help" className={S.tool === "place" && S.placing?.model === "IP-PHONE" ? "on" : ""} onClick={e => add(e, "host", "IP-PHONE")}>+ IP phone</button>
        <span className="add-group">
          <button data-add="iot" aria-describedby="placement-help" className={S.tool === "place" && MODELS[S.placing?.model]?.iot ? "on" : ""} onClick={e => add(e, "host", iot, radio)}>+ IoT device</button>
          <select className="model-menu" data-model="iot" aria-label="IoT or industrial device" title="Which device the + IoT device button adds" value={iot} onChange={e => setIot(e.target.value)}>
            {modelNames("host").filter(m => MODELS[m].iot).map(m => <option key={m} value={m}>{MODELS[m].title}</option>)}
          </select>
          <select className="model-menu" data-connection aria-label="How the IoT device connects" value={radio ? "wifi" : "cable"} onChange={e => setRadio(e.target.value === "wifi")}>
            <option value="cable">Cable</option><option value="wifi">Wi-Fi</option>
          </select></span>
        <button data-add="wall" disabled={!S.spec} title="A box of walls that weakens Wi-Fi" onClick={() => { addWall(); if (addOpen) closeAdd(); }}>+ Wall</button>
        {phone && notes}
        <span id="placement-help" hidden>Press Enter or Space to place at the next free position. To choose a position, click the device button, then the map.</span>
      </div>
    </div>
    <div className="tool-group map-tools" role="group" aria-label="Map tools">
      {tool("select", "Select a device to edit it or a cable to see its details", "Select")}
      {tool("delete", "Choose a cable or a device to delete it", "Delete")}
      {!phone && <HistoryButtons />}
    </div>
    <div className="cable-tools"><CablePalette /></div>
    {!phone && notes}
    <span id="toolHint" className={`toolhint${S.tool === "cable" ? " cabling" : ""}`} role="status">{toolHint(S)}</span>
  </div>;
}

/** A text field that commits on the browser's native `change` (Enter or leaving the field). A refused edit puts the old text back, marks the field
 *  invalid and says why right next to it (the same text is in the error strip above the map). */
function Field({field, name, value, onCommit, ...rest}) {
  const ref = useRef(null), commit = useRef(onCommit), msgId = useId(), [bad, setBad] = useState("");
  commit.current = onCommit;
  useEffect(() => {
    const el = ref.current;
    const refuse = why => { el.value = value; setBad(why || "That value was not accepted, so the old one is back."); };
    const on = () => {
      try { if (commit.current(el.value) === false) refuse(getState().errors[0]); else setBad(""); }
      catch (e) { showErrors([e.message]); refuse(e.message); }
    };
    el.addEventListener("change", on); return () => el.removeEventListener("change", on);
  });   // every render: the input element is replaced when its key changes
  return <>
    <input ref={ref} defaultValue={value} data-f={field} {...rest} key={`${name}:${value}`} aria-invalid={bad ? true : undefined} aria-describedby={bad ? msgId : undefined} onInput={() => bad && setBad("")} />
    {bad && <small id={msgId} className="field-err" role="alert">{bad}</small>}
  </>;
}

export function EditForm({n, spec}) {
  const vlanText = p => { const c = n.vlans && n.vlans[p]; if (!c) return ""; const v = portVlan(c); return v.trunk ? `trunk ${v.allowedAll ? "all" : v.list.join(",")}${v.native !== undefined ? ` native ${v.native}` : ""}` : c.access !== undefined ? String(c.access) : ""; };
  return <>
    <h4>Edit</h4>
    <div className="edit">
      <label><span>{isPlainBox(n.kind) ? "Name" : "Hostname"}</span><Field field="name" name={n.name} value={n.name} aria-label={isPlainBox(n.kind) ? "Name" : "Hostname"} onCommit={v => editField(n, "name", v)} /></label>
      {isPlainBox(n.kind) ? null : n.kind === "switch"
        ? [...new Set(cabledPorts(spec, n.name))].map(p => <label key={p}><span>{p}</span>
          <Field field="vlan" name={n.name + p} value={vlanText(p)} data-port={p} placeholder="VLAN 1 (access)" aria-label={`VLAN of ${p}`} onCommit={v => editField(n, "vlan", v, p)} /></label>)
        : <>
          {Object.entries(n.ifaces || {}).map(([i, ip]) => <Fragment key={i}><label><span>{i}</span>
            <Field field="addr" name={n.name + i} value={ip ?? ""} data-iface={i} placeholder="10.0.0.1/24 or dhcp" aria-label={`Address of ${i}`} onCommit={v => editField(n, "addr", v, i)} /></label>
            {furtherOf(n, i).length > 0 && <p className="hint">{i} also has {furtherOf(n, i).join(", ")}</p>}</Fragment>)}
          <label><span>Gateway</span><Field field="gw" name={n.name} value={n.gw || ""} placeholder="10.0.0.1" aria-label="Default gateway" onCommit={v => editField(n, "gw", v)} /></label>
        </>}
      <button className="del" data-f="delete" onClick={() => deleteNode(n.name)}>Delete {n.name}</button>
    </div>
  </>;
}
