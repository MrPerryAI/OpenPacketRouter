// Walls on the map: boxes that take strength from Wi-Fi at each side a signal passes through (engine/src/radio.js). They are part
// of the network (spec.walls, in metres), unlike notes and boxes, which are only drawings.
import {useState} from "react";
import {useStore, getState, changeWall, removeWall, selectWall} from "../store.js";
import {MAP_UNITS_PER_METRE as U} from "../wireless.js";
import {DEFAULT_WALL_LOSS} from "../../../engine/src/radio.js";

const round = v => Math.round(v * 4) / 4;

function Wall({w, i, selected}) {
  const [drag, setDrag] = useState(null);
  const shown = drag || w;
  function start(e, resize) {
    if (e.button !== 0 || !e.isPrimary) return;
    if (["place", "note"].includes(getState().tool)) return e.preventDefault();   // the map places what is armed; the wall does not take the keyboard
    e.stopPropagation();
    e.preventDefault();
    if (getState().tool === "delete") return removeWall(i);
    selectWall(i);
    e.currentTarget.closest("[data-wall]").focus({preventScroll: true});
    const svg = e.currentTarget.ownerSVGElement, vp = svg.querySelector(".viewport");
    const at = ev => new DOMPoint(ev.clientX, ev.clientY).matrixTransform(vp.getScreenCTM().inverse());
    const from = at(e);
    let next = null;
    const move = ev => {
      const to = at(ev), dx = (to.x - from.x) / U, dy = (to.y - from.y) / U;
      next = resize ? {...w, w: Math.max(1, round(w.w + dx)), h: Math.max(1, round(w.h + dy))} : {...w, x: round(w.x + dx), y: round(w.y + dy)};
      setDrag(next);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      setDrag(null);
      if (next) changeWall(i, next);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }
  function key(e) {
    const d = {ArrowLeft: [-2, 0], ArrowRight: [2, 0], ArrowUp: [0, -2], ArrowDown: [0, 2]}[e.key];
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (d) changeWall(i, e.shiftKey ? {...w, w: Math.max(1, w.w + d[0]), h: Math.max(1, w.h + d[1])} : {...w, x: w.x + d[0], y: w.y + d[1]});
    else if (e.key === "Delete" || e.key === "Backspace") {
      if (getState().selected && getState().tool !== "delete") return;   // let the map delete the highlighted devices
      // keep the keyboard on the map: the wall that moved into this place, or the map itself
      const map = e.currentTarget.ownerSVGElement;
      removeWall(i);
      requestAnimationFrame(() => (map.querySelector(`[data-wall="${i}"]`) || map.querySelector("[data-wall]") || map.querySelector(".node"))?.focus());
    }
    else if (e.key === "Enter" || e.key === " ") selectWall(i);
    else if (e.key === "Escape") selectWall(null);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }
  const W = shown.w * U, H = shown.h * U;
  // Only the edge takes the pointer: devices inside a room stay easy to reach.
  return <g className={`wall${selected ? " selected" : ""}`} data-wall={i} transform={`translate(${shown.x * U},${shown.y * U})`} tabIndex={0} role="button" onKeyDown={key}
    aria-label={`Wall box ${i + 1}, ${shown.w} by ${shown.h} metres. Arrow keys move it, Shift and arrow keys resize it, Delete removes it.`} onFocus={() => selectWall(i)}>
    <rect className="wall-line" width={W} height={H} />
    <rect className="wall-hit" width={W} height={H} onPointerDown={e => start(e)} />
    <g onPointerDown={e => start(e, true)}>
      <rect className="resize-hit" x={W - 16} y={H - 16} width={32} height={32} />
      <rect className="resize" x={W - 6} y={H - 6} width={12} height={12} rx={2} />
    </g>
  </g>;
}

export default function Walls() {
  const S = useStore();
  return <g className="walls">{(S.spec.walls || []).map((w, i) => <Wall key={i} w={w} i={i} selected={S.selWall === i} />)}</g>;
}

export function WallCard({tf}) {
  const S = useStore();
  const i = S.selWall, w = i === null ? null : S.spec?.walls?.[i];
  if (!w || S.tool !== "select") return null;
  const side = w.x * U * tf.k + tf.x > 450 ? "left" : "right";
  const number = (label, key, min) => <label>{label}
    <input key={`${i}:${key}:${w[key]}`} type="number" step="0.25" min={min} defaultValue={w[key] ?? DEFAULT_WALL_LOSS}
      onBlur={e => { const v = Number(e.target.value); if (e.target.value !== "" && Number.isFinite(v) && v !== (w[key] ?? DEFAULT_WALL_LOSS)) changeWall(i, {...w, [key]: v}); }}
      onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }} />
  </label>;
  return <div className={`note-card ${side}`} role="group" aria-label="Wall settings">
    {number("Width in metres", "w", 1)}
    {number("Depth in metres", "h", 1)}
    {number("Signal lost at each side (dB)", "loss", 0)}
    <div className="note-actions">
      <button type="button" onClick={() => removeWall(i)}>Delete wall</button>
      <button type="button" onClick={() => selectWall(null)}>Done</button>
    </div>
  </div>;
}
