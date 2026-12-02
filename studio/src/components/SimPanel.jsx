// Simulation mode: step through the recorded run one frame at a time. A controls row, a protocol filter bar (the same
// `hidden` state as the Show checkboxes), a virtualized event table grouped by action, and a card for the current step.
import {useEffect, useLayoutEffect, useMemo, useRef, useState} from "react";
import {useStore, stop, goto, shown, togglePlay, stepForward, stepBack, toStart, setFilter, setAllFilters, jumpToKind, setSimInterval, inspectStep} from "../store.js";
import {KINDS, kindName, pktVar} from "../constants.js";
import {MAX_STEPS} from "../sim.js";

const ROW = 28;   // px: every table row (frame or group header) has this height, which is what makes the list cheap to virtualize
const relMs = (S, st) => { const a = S.sim.actions[st.action], t0 = S.sim.steps[a.first]?.t ?? st.t, d = (st.t - t0) * 1000; return d.toFixed(d < 10 ? 3 : d < 100 ? 2 : 1); };
const kindCounts = S => { const c = {}; for (const st of S.sim ? S.sim.steps : []) c[st.kind] = (c[st.kind] || 0) + 1; return c; };

export function SimControls({S, lead}) {
  const n = S.sim ? S.sim.steps.length : 0, vis = n ? S.sim.steps.filter(st => shown(S, st)).length : 0;
  const counts = kindCounts(S), kinds = KINDS.filter(k => counts[k]);
  const [jump, setJump] = useState("");
  const jk = kinds.includes(jump) ? jump : kinds[0] || "";
  const st = S.sim && S.sim.steps[S.step];
  const pos = n ? `${S.step + 1} / ${n}${S.sim.truncated ? "+" : ""}${vis < n ? ` · ${vis} shown` : ""}` : "no frames";
  return <div className="player sim-controls">
    {lead}
    <span className="seg-group" role="group" aria-label="Step through the run">
      <button id="first" aria-label="Reset to the start" title="Reset to the start (Home)" onClick={toStart}>⏮</button>
      <button id="back" aria-label="Back one step" title="Back one step (←)" onClick={stepBack}>◀ Back</button>
      <button id="step" aria-label="Capture, forward to the next frame" title="Capture / forward to the next frame (→)" onClick={stepForward}>Forward ▶|</button>
      <button id="play" className={S.playing ? "on" : ""} aria-label="Auto-play or pause" title="Auto-play / pause (Space)" onClick={togglePlay}>{S.playing ? "⏸ Pause" : "▶ Auto-play"}</button>
    </span>
    <label className="speed">Every <input type="range" id="simInterval" aria-label="Auto-play step interval" min="100" max="3000" step="100" value={S.simMs}
      onChange={e => setSimInterval(e.target.value)} /><output id="simIntervalOut">{S.simMs >= 1000 ? `${(S.simMs / 1000).toFixed(1)} s` : `${S.simMs} ms`}</output></label>
    <span className="seg-group" role="group" aria-label="Jump to a protocol">
      <button type="button" id="jumpPrev" disabled={!jk} title={jk ? "Previous frame of this protocol" : "There are no frames to jump through: run an action first"} aria-label="Previous event of the chosen protocol" onClick={() => jumpToKind(jk, -1)}>◀</button>
      <select id="jumpKind" aria-label="Protocol to jump to" value={jk} onChange={e => setJump(e.target.value)}>{kinds.map(k => <option key={k} value={k}>{kindName(k)}</option>)}</select>
      <button type="button" id="jumpNext" disabled={!jk} title={jk ? "Jump to the next frame of this protocol" : "There are no frames to jump through: run an action first"} aria-label="Next event of the chosen protocol" onClick={() => jumpToKind(jk, 1)}>Next ▶</button>
    </span>
    <span id="counter" className="counter" aria-live="polite">Frame {pos}</span>
  </div>;
}

/** Shown whenever the recording stopped at its frame cap: playback and counts would otherwise just end early without saying why. */
export function CapNotice({S}) {
  if (!S.sim || !S.sim.truncated) return null;
  return <p id="capNotice" className="cap-notice" role="status"><b>Recording stopped at {MAX_STEPS.toLocaleString("en-US")} frames.</b> Later frames were not captured, so the list, counts and playback end early. This usually means traffic that never stops, such as a switching loop: cut a cable or turn on spanning tree to record the whole run.</p>;
}

export function SimFilters({S}) {
  const count = kindCounts(S), kinds = KINDS.filter(k => count[k]);
  if (!kinds.length) return null;
  return <div id="simFilters" className="sim-filters" role="group" aria-label="Show these protocols">
    <span className="sf-title">Protocols</span>
    {kinds.map(k => <label key={k} className={`chip${S.hidden.has(k) ? "" : " on"}`} style={{"--c": pktVar(k)}}>
      <input type="checkbox" data-kind={k} checked={!S.hidden.has(k)} onChange={e => setFilter(k, e.target.checked)} />
      <i />{kindName(k)}<span className="n">{count[k]}</span>
    </label>)}
    <span className="sf-all"><button type="button" id="showAll" onClick={() => setAllFilters(true)}>Show all</button><button type="button" id="showNone" onClick={() => setAllFilters(false)}>Show none</button></span>
  </div>;
}

/** Group header rows and frame rows, in order, for the frames that pass the filter; groups whose frames are all filtered out are left out. */
function buildItems(S, collapsed) {
  const items = [], steps = S.sim.steps;
  S.sim.actions.forEach((a, k) => {
    const rows = []; for (let i = a.first; i <= a.last; i++) if (steps[i] && shown(S, steps[i])) rows.push(i);
    const total = a.last - a.first + 1;
    if (!rows.length && total > 0) return;   // all its frames are filtered out; an action that never put a frame on the wire still gets its row
    items.push({head: true, k, a, shownN: rows.length, total});
    if (!collapsed.has(k)) for (const i of rows) items.push({i});
  });
  return items;
}

function EventTable({S}) {
  const box = useRef(null), [collapsed, setCollapsed] = useState(() => new Set()), [view, setView] = useState({top: 0, h: 300});
  const items = useMemo(() => S.sim ? buildItems(S, collapsed) : [], [S.sim, S.hidden, collapsed]);
  const total = S.sim ? S.sim.steps.length : 0, rowsN = items.reduce((n, it) => n + (it.head ? 0 : 1), 0);
  const cur = S.sim && S.sim.steps[S.step];
  useEffect(() => { if (cur && collapsed.has(cur.action)) setCollapsed(c => { const x = new Set(c); x.delete(cur.action); return x; }); }, [S.step]);   // a jump into a folded group opens it
  useLayoutEffect(() => {
    const el = box.current; if (!el) return;
    const measure = () => setView(v => v.h === el.clientHeight ? v : {...v, h: el.clientHeight});
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure); ro.observe(el); return () => ro.disconnect();
  }, []);
  useEffect(() => {   // keep the current frame in view
    const el = box.current; if (!el || !cur) return;
    const at = items.findIndex(it => it.i === S.step); if (at < 0) return;
    const top = at * ROW, h = el.clientHeight;
    // rows sit under the sticky header (one ROW tall), so the visible band in row coordinates is [scrollTop, scrollTop + h - ROW]
    if (top < el.scrollTop + ROW) el.scrollTop = Math.max(0, top - ROW);   // leave the group header above it visible when there is room
    else if (top + ROW > el.scrollTop + h - ROW) el.scrollTop = top + 2 * ROW - h;
  }, [S.step, items]);
  const from = Math.max(0, Math.floor(view.top / ROW) - 8), to = Math.min(items.length, Math.ceil((view.top + view.h) / ROW) + 8);
  const toggle = k => setCollapsed(c => { const x = new Set(c); x.has(k) ? x.delete(k) : x.add(k); return x; });
  const idle = !S.sim || (!total && !S.sim.actions.length);
  return <div className="sim-table" role="table" aria-label="Recorded frames" aria-rowcount={rowsN}>
    <div id="simEvents" className="sim-body" data-rows={rowsN} data-total={total} ref={box} onScroll={e => { const top = e.currentTarget.scrollTop; setView(v => ({...v, top})); }}>
      <div className="sim-row sim-th" role="row"><span role="columnheader">#</span><span role="columnheader">t (ms)</span><span role="columnheader">From</span><span role="columnheader">To</span><span role="columnheader">Protocol</span><span role="columnheader">Summary</span></div>
      {idle ? <p className="hint pad">No frames yet.</p> : !items.length ? <p className="hint pad">Every protocol is hidden. Turn some back on above.</p> :
      <div style={{height: items.length * ROW, position: "relative"}}>
        {items.slice(from, to).map((it, j) => {
          const y = (from + j) * ROW;
          if (it.head) {
            const open = !collapsed.has(it.k), r = it.a.result, bad = r && !(r.ok || r.reached || it.a.action.do === "udpBurst") && ["ping", "traceroute", "dns", "dhcp", "tcp"].includes(it.a.action.do);
            return <div key={"g" + it.k} className="sim-group" role="row" aria-expanded={open} data-action={it.k} style={{top: y}} onClick={() => toggle(it.k)}>
              <span className="caret">{open ? "▾" : "▸"}</span><b>{`${it.k + 1}. ${it.a.summary}`}</b>{bad && <span className="bad" title="This action did not succeed">✘</span>}
              <small>{it.total === 0 ? "no frames on the wire" : it.shownN === it.total ? `${it.total} frame${it.total === 1 ? "" : "s"}` : `${it.shownN} of ${it.total} frames`}</small>
            </div>;
          }
          const st = S.sim.steps[it.i], on = it.i === S.step;
          return <div key={it.i} className={`sim-row sim-ev${on ? " current" : ""}${st.lost ? " lost" : ""}`} role="row" aria-selected={on} data-step={it.i} style={{top: y}} title={st.desc}
            onClick={() => { stop(); goto(it.i); }}>
            <span className="num">{it.i + 1}</span><span className="num">{relMs(S, st)}</span>
            <span className="dev">{st.from} <small>{st.fromIf}</small></span><span className="dev">{st.to} <small>{st.toIf}</small></span>
            <span className="proto"><i style={{background: pktVar(st.kind)}} />{kindName(st.kind)}</span>
            <span className="sum">{st.desc}</span>
          </div>;
        })}
      </div>}
    </div>
  </div>;
}

function StepDetail({S}) {
  const st = S.sim && S.sim.steps[S.step];
  if (!st) return <div id="simDetail" className="sim-detail"><h3>Current step</h3><p className="hint">{S.sim && S.sim.steps.length ? "Press Forward or → to capture the first frame, or click a row." : "Nothing to step through."}</p></div>;
  const a = S.sim.actions[st.action], next = S.sim.steps[S.step + 1];
  const notes = st.notes.concat(!next || next.action !== st.action ? a.tail : []);
  const here = notes.filter(e => e.node === st.from), other = notes.filter(e => e.node !== st.from);
  return <div id="simDetail" className="sim-detail" aria-live="polite">
    <div className="sd-head"><h3>Step {S.step + 1}</h3><span className="proto"><i style={{background: pktVar(st.kind)}} />{kindName(st.kind)}</span>
      <button type="button" id="inspectBtn" onClick={() => inspectStep(S.step)}>Inspect PDU</button></div>
    <div className="sd-sec"><h4>At device <b>{st.from}</b></h4>
      {here.length ? <ul>{here.map((e, i) => <li key={i}>{e.detail}</li>)}</ul> : <p className="hint">{S.step > 0 && S.sim.steps[S.step - 1].t === st.t && S.sim.steps[S.step - 1].from === st.from ? "Same decision as the frame before." : "No decision recorded: the device sent this on its own."}</p>}
      {other.length > 0 && <details className="more"><summary>{other.length} note{other.length === 1 ? "" : "s"} from other devices</summary><ul>{other.map((e, i) => <li key={i}><b>{e.node}</b> {e.detail}</li>)}</ul></details>}
    </div>
    <div className="sd-sec"><h4>Out</h4>
      <p className="out">Frame on cable <b>{st.from}</b>:{st.fromIf} → <b>{st.to}</b>:{st.toIf}{st.vlan ? ` (VLAN ${st.vlan})` : ""}</p>
      <p className="desc">{st.desc}{st.lost && <b className="lostmark"> ✘ lost on arrival (drop once)</b>}</p>
    </div>
  </div>;
}

export function SimDock({S}) {
  const [h, setH] = useState(() => { try { return Math.max(160, Math.min(640, +localStorage.getItem("studio-sim-h") || 250)); } catch { return 250; } });
  const drag = e => {
    e.preventDefault(); const y0 = e.clientY, h0 = h; let last = h0;
    const move = ev => { last = Math.max(160, Math.min(640, h0 + (y0 - ev.clientY))); setH(last); };
    const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); try { localStorage.setItem("studio-sim-h", String(last)); } catch { /* ignore */ } };
    addEventListener("pointermove", move); addEventListener("pointerup", up);
  };
  return <div className="sim-dock">
    <div className="sim-grip" role="separator" aria-orientation="horizontal" aria-label="Resize the event list" title="Drag to resize" onPointerDown={drag} />
    <div className="sim-split" style={{"--sim-h": `${h}px`}}><EventTable S={S} /><StepDetail S={S} /></div>
  </div>;
}
