// Text notes and boxes on the map, drawn behind the cables and devices, and the small card that edits the selected one.
// Text is only ever rendered as text. Changes become one undo step when a drag ends or a field is left (store.js).
import {useEffect, useRef} from "react";
import {useStore, getState, set, changeAnnotation, finishNote, commitAnnotations, removeAnnotation, selectAnnotation} from "../store.js";
import {COLORS, MAX_LABEL, MAX_TEXT, noteLines} from "../annotations.js";

const CHAR = 6.6, LINE = 16, PAD = 8;
const colorClass = a => a.color ? ` c-${a.color}` : "";
const nameOf = a => a.type === "note" ? a.text.replace(/\s+/g, " ").trim().slice(0, 60) || "empty" : a.label || "no label";
const kindOf = a => a.type === "note" ? "Note" : "Box";

const focusItem = id => document.querySelector(`#map [data-annotation="${id}"]`)?.focus({preventScroll: true});
function remove(id) {
  removeAnnotation(id);
  document.getElementById("map")?.focus({preventScroll: true});
}

/** Drag to move, or (on the corner handle) to resize a box. */
function startDrag(e, a, resize) {
  if (e.button !== 0 || !e.isPrimary) return;
  e.stopPropagation();
  e.preventDefault();
  if (getState().tool === "delete") return remove(a.id);
  selectAnnotation(a.id);
  const svg = e.currentTarget.ownerSVGElement, vp = svg.querySelector(".viewport");
  const at = ev => new DOMPoint(ev.clientX, ev.clientY).matrixTransform(vp.getScreenCTM().inverse());
  const from = at(e), screen = {x: e.clientX, y: e.clientY};
  focusItem(a.id);
  let moved = false;
  const move = ev => {
    if (ev.pointerId !== e.pointerId) return;
    moved ||= Math.hypot(ev.clientX - screen.x, ev.clientY - screen.y) > 3;
    if (!moved) return;
    const to = at(ev), dx = to.x - from.x, dy = to.y - from.y;
    changeAnnotation(a.id, resize ? {w: a.w + dx, h: a.h + dy} : {x: a.x + dx, y: a.y + dy});
  };
  const up = ev => {
    if (ev.pointerId !== e.pointerId) return;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    commitAnnotations();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
}

function onKey(e, a) {
  const step = 10, d = {ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step]}[e.key];
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (d) {
    changeAnnotation(a.id, e.shiftKey && a.type === "box" ? {w: a.w + d[0], h: a.h + d[1]} : {x: a.x + d[0], y: a.y + d[1]});
    commitAnnotations();
  } else if (e.key === "Enter" || e.key === " ") {
    if (getState().tool === "delete") remove(a.id);
    else { selectAnnotation(a.id); set({noteFocus: {id: a.id}}); }
  } else if (e.key === "Delete" || e.key === "Backspace") {
    if (getState().selected && getState().tool !== "delete") return;   // let the map delete the highlighted devices
    remove(a.id);
  }
  else if (e.key === "Escape") selectAnnotation(null);
  else return;
  e.preventDefault();
  e.stopPropagation();
}

function Item({a, selected}) {
  const props = {className: `annotation ${a.type}${colorClass(a)}${selected ? " selected" : ""}`, "data-annotation": a.id, transform: `translate(${a.x},${a.y})`, tabIndex: 0, role: "button",
    "aria-label": `${kindOf(a)}: ${nameOf(a)}. Enter edits it, arrow keys move it, ${a.type === "box" ? "Shift and arrow keys resize it, " : ""}Delete removes it.`,
    onKeyDown: e => onKey(e, a), onFocus: () => { if (getState().tool === "select") selectAnnotation(a.id); }};
  if (a.type === "note") {
    const lines = noteLines(a.text || "Note"), w = Math.max(60, Math.max(...lines.map(l => l.length)) * CHAR + PAD * 2), h = lines.length * LINE + PAD * 2 - 3;
    return <g {...props} onPointerDown={e => startDrag(e, a)}>
      <rect className="paper" width={w} height={h} rx={4} />
      <text className={a.text ? undefined : "empty"}>{lines.map((l, i) => <tspan key={i} x={PAD} y={PAD + 11 + i * LINE} xmlSpace="preserve">{l}</tspan>)}</text>
    </g>;
  }
  // Only the edge and the label take the pointer: the inside stays free for selecting, cabling and moving the map.
  return <g {...props}>
    <rect className="area" width={a.w} height={a.h} rx={6} />
    <rect className="edge" width={a.w} height={a.h} rx={6} onPointerDown={e => startDrag(e, a)} />
    {a.label && <text className="label" x={PAD} y={LINE} onPointerDown={e => startDrag(e, a)}>{a.label}</text>}
    <g onPointerDown={e => startDrag(e, a, true)}>
      <rect className="resize-hit" x={a.w - 16} y={a.h - 16} width={32} height={32} />
      <rect className="resize" x={a.w - 6} y={a.h - 6} width={12} height={12} rx={2} />
    </g>
  </g>;
}

export default function Annotations() {
  const S = useStore();
  const boxes = S.annotations.filter(a => a.type === "box"), notes = S.annotations.filter(a => a.type === "note");
  return <g className="annotations">{[...boxes, ...notes].map(a => <Item key={a.id} a={a} selected={S.selNote === a.id} />)}</g>;
}

/** Edits the selected note or box. It sits on the side of the map away from it. */
export function AnnotationCard({tf}) {
  const S = useStore(), field = useRef(null);
  const a = S.annotations.find(x => x.id === S.selNote);
  useEffect(() => {
    if (S.noteFocus && S.noteFocus.id === a?.id) { field.current.focus(); set({noteFocus: null}); }
  }, [S.noteFocus, a?.id]);
  if (!a || S.tool !== "select") return null;
  const side = a.x * tf.k + tf.x > 450 ? "left" : "right";
  const text = a.type === "note";
  const Field = text ? "textarea" : "input";
  const escape = e => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    finishNote();
    focusItem(a.id);
  };
  return <div className={`note-card ${side}`} role="group" aria-label={`${kindOf(a)} settings`} onKeyDown={escape}>
    <label>{text ? "Text" : "Label"}
      <Field ref={field} key={a.id} value={text ? a.text : a.label} maxLength={text ? MAX_TEXT : MAX_LABEL} {...(text ? {rows: 4} : {})}
        onChange={e => changeAnnotation(a.id, {[text ? "text" : "label"]: e.target.value})} onBlur={finishNote} />
    </label>
    <label>Color
      <select value={a.color || ""} onChange={e => { changeAnnotation(a.id, {color: e.target.value}); commitAnnotations(); }}>
        {COLORS.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
    </label>
    <div className="note-actions">
      <button type="button" onClick={() => remove(a.id)}>Delete {kindOf(a).toLowerCase()}</button>
      <button type="button" onClick={() => selectAnnotation(null)}>Done</button>
    </div>
  </div>;
}
