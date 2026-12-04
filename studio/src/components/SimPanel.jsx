// Simulation mode: step through the recorded run one frame at a time. A controls row, a protocol filter bar (the same
// `hidden` state as the Show checkboxes), a virtualized event table grouped by action, and a card for the current step.
import {useEffect, useLayoutEffect, useMemo, useRef, useState} from "react";
import {useStore, stop, browse, shown, togglePlay, stepForward, stepBack, toStart, setFilter, setAllFilters, jumpToKind, setSimInterval, inspectStep, fastForward, isFollowedFrame} from "../store.js";
import {KINDS, kindName, pktVar} from "../constants.js";
import {TestBadge} from "./ActionsPanel.jsx";

const ROW = 28;   // px: every table row (frame or group header) has this height, which is what makes the list cheap to virtualize
const rowKey = it => it.head ? it.key : String(it.i);
const relMs = (t0, st) => { const d = (st.t - t0) * 1000; return d.toFixed(d < 10 ? 3 : d < 100 ? 2 : 1); };
const kindCounts = S => { const c = {}; for (const st of S.sim ? S.sim.steps : []) c[st.kind] = (c[st.kind] || 0) + 1; return c; };

export function SimControls({S, lead}) {
  const n = S.sim ? S.sim.steps.length : 0, vis = n ? S.sim.steps.filter(st => shown(S, st)).length : 0;
  const counts = kindCounts(S), kinds = KINDS.filter(k => counts[k]);
  const [jump, setJump] = useState("");
  const jk = kinds.includes(jump) ? jump : kinds[0] || "";
  const st = S.sim && S.sim.steps[S.step];
  const pos = n ? `${S.step + 1} / ${n}${S.sim.dropped ? ` · ${S.sim.dropped.toLocaleString("en-US")} older dropped` : ""}${vis < n ? ` · ${vis} shown` : ""}` : "no frames";
  return <div className="player sim-controls">
    {lead}
    <span className="seg-group" role="group" aria-label="Step through the run">
      <button id="first" aria-label="First recorded frame" title="First recorded frame (Home)" onClick={toStart}>⏮</button>
      <button id="back" aria-label="Back one step" title="Back one step (←)" onClick={stepBack}>◀ Back</button>
      <button id="step" aria-label={S.followedTest ? "Forward to the next test frame" : "Capture, forward to the next frame"} title={S.followedTest ? "Next frame of this test (→)" : "Capture / forward to the next frame (→)"} onClick={stepForward}>Forward ▶|</button>
      <button id="play" className={S.playing ? "on" : ""} aria-label="Auto-play or pause" title="Auto-play / pause (Space)" onClick={togglePlay}>{S.playing ? "⏸ Pause" : "▶ Auto-play"}</button>
    </span>
    <label className="speed">Every <input type="range" id="simInterval" aria-label="Auto-play step interval" min="100" max="3000" step="100" value={S.simMs}
      onChange={e => setSimInterval(e.target.value)} /><output id="simIntervalOut">{S.simMs >= 1000 ? `${(S.simMs / 1000).toFixed(1)} s` : `${S.simMs} ms`}</output></label>
    <span className="seg-group" role="group" aria-label="Jump to a protocol">
      <button type="button" id="jumpPrev" disabled={!jk} title={jk ? "Previous frame of this protocol" : "There are no frames to jump through: run an action first"} aria-label="Previous event of the chosen protocol" onClick={() => jumpToKind(jk, -1)}>◀</button>
      <select id="jumpKind" aria-label="Protocol to jump to" value={jk} onChange={e => setJump(e.target.value)}>{kinds.map(k => <option key={k} value={k}>{kindName(k)}</option>)}</select>
      <button type="button" id="jumpNext" disabled={!jk} title={jk ? "Jump to the next frame of this protocol" : "There are no frames to jump through: run an action first"} aria-label="Next event of the chosen protocol" onClick={() => jumpToKind(jk, 1)}>Next ▶</button>
    </span>
    <span className="seg-group" role="group" aria-label="Fast forward"><button type="button" id="ff10" title="Move the paused network 10 simulated seconds ahead at once" onClick={() => fastForward(10)}>+10 s</button>
      <button type="button" id="ff60" title="Move the paused network 60 simulated seconds ahead at once" onClick={() => fastForward(60)}>+60 s</button></span>
    <span id="counter" className="counter" aria-live={S.playing ? "off" : "polite"}>Frame {pos}</span>
    <span id="netClock" className="counter" title="Simulated time of the network (paused here: Forward moves it one event)">{`t = ${S.clock.t.toFixed(3)} s`}</span>
  </div>;
}

/** Shown whenever the recording stopped at its frame cap: playback and counts would otherwise just end early without saying why. */
export function CapNotice({S}) {
  if (!S.sim || !S.sim.dropped) return null;
  return <p id="capNotice" className="cap-notice" role="status"><b>{S.sim.dropped.toLocaleString("en-US")} older frames were dropped.</b> The list keeps the newest {S.sim.steps.length.toLocaleString("en-US")} (a bounded ring buffer), so earlier events can no longer be revisited. Very busy traffic such as a switching loop fills it quickly: cut a cable or turn on spanning tree to record the whole run.</p>;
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

/** Group header rows and frame rows, in order. A group is a run of frames of one action (or of the network running on its own, k = -1); an action
 *  that put no frame on the wire still gets its row. Groups whose frames are all filtered out are left out. */
function buildItems(S, collapsed) {
  const items = [], steps = S.sim.steps, acts = S.sim.actions, groups = [];
  const empty = acts.map((a, k) => ({a, k})).filter(({a}) => a.last < a.first);
  let e = 0;
  for (let i = 0; i < steps.length;) {
    while (e < empty.length && empty[e].a.first <= i) { groups.push({k: empty[e].k, a: empty[e].a, from: empty[e].a.first, to: empty[e].a.first - 1, key: `${empty[e].k}@e`}); e++; }
    let j = i; while (j + 1 < steps.length && steps[j + 1].action === steps[i].action) j++;
    const k = steps[i].action;
    groups.push({k, a: acts[k] || S.sim.background, from: i, to: j, key: `${k}@${i}`}); i = j + 1;
  }
  for (; e < empty.length; e++) groups.push({k: empty[e].k, a: empty[e].a, from: empty[e].a.first, to: empty[e].a.first - 1, key: `${empty[e].k}@e`});
  for (const g of groups) {
    if (S.onlyTest && g.k !== S.followedTest.k) continue;
    const rows = []; for (let i = g.from; i <= g.to; i++) if (shown(S, steps[i])) rows.push(i);
    const total = g.to - g.from + 1;
    if (!rows.length && total > 0) continue;
    items.push({head: true, k: g.k, key: g.key, a: g.a, shownN: rows.length, total});
    if (!collapsed.has(g.key)) for (const i of rows) items.push({i, t0: steps[g.from]?.t ?? steps[i].t});
  }
  return items;
}

function EventTable({S}) {
  const box = useRef(null), pendingFocus = useRef(null), [active, setActive] = useState(null);
  const [collapsed, setCollapsed] = useState(() => new Set()), [view, setView] = useState({top: 0, h: 300});
  const items = useMemo(() => S.sim ? buildItems(S, collapsed) : [], [S.sim, S.hidden, S.onlyTest, S.followedTest, collapsed]);
  const total = S.sim ? S.sim.steps.length : 0, rowsN = items.reduce((n, it) => n + (it.head ? 0 : 1), 0);
  const cur = S.sim && S.sim.steps[S.step];
  useEffect(() => { if (!cur) return; const g = [...collapsed].find(key => { const [k, at] = key.split("@"); return +k === cur.action && at !== "e" && +at <= S.step && !S.sim.steps.slice(+at, S.step + 1).some(s => s.action !== cur.action); }); if (g) setCollapsed(c => { const x = new Set(c); x.delete(g); return x; }); }, [S.step]);   // a jump into a folded group opens it
  useLayoutEffect(() => {
    const el = box.current; if (!el) return;
    const measure = () => setView(v => v.h === el.clientHeight ? v : {...v, h: el.clientHeight});
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure); ro.observe(el); return () => ro.disconnect();
  }, []);
  useEffect(() => {   // keep the current frame in view
    const el = box.current; if (!el || !cur || el.contains(document.activeElement)) return;
    const at = items.findIndex(it => it.i === S.step); if (at < 0) return;
    const top = at * ROW, h = el.clientHeight;
    // rows sit under the sticky header (one ROW tall), so the visible band in row coordinates is [scrollTop, scrollTop + h - ROW]
    if (top < el.scrollTop + ROW) el.scrollTop = Math.max(0, top - ROW);   // leave the group header above it visible when there is room
    else if (top + ROW > el.scrollTop + h - ROW) el.scrollTop = top + 2 * ROW - h;
  }, [S.step, items]);
  useLayoutEffect(() => {
    if (pendingFocus.current === null) return;
    const index = items.findIndex(it => rowKey(it) === pendingFocus.current);
    const el = box.current;
    if (index !== -1) {
      const top = index * ROW;
      if (top < el.scrollTop) el.scrollTop = top;
      else if (top + 2 * ROW > el.scrollTop + el.clientHeight) el.scrollTop = top + 2 * ROW - el.clientHeight;
      el.scrollLeft = 0;
      el.querySelector(`button[data-event-index="${index}"]`)?.focus({preventScroll: true});
    }
    pendingFocus.current = null;
  }, [active, items]);
  const from = Math.max(0, Math.floor(view.top / ROW) - 8), to = Math.min(items.length, Math.ceil((view.top + view.h) / ROW) + 8);
  const activeIndex = items.findIndex(it => rowKey(it) === active);
  const firstVisible = Math.ceil(view.top / ROW);
  const visibleEnd = Math.floor((view.top + view.h) / ROW) - 1;
  const available = it => !it.head || it.shownN > 0;
  let entry = activeIndex;
  if (entry < 0) {
    const visible = items.slice(firstVisible, visibleEnd);
    let next = visible.findIndex(it => !it.head);
    if (next < 0) next = visible.findIndex(available);
    entry = next >= 0 ? firstVisible + next : items.findIndex(available);
  }
  // Keep a focused button mounted when scrolling moves it outside the rendered window.
  const indices = Array.from({length: Math.max(0, to - from)}, (_, j) => from + j);
  if (entry >= 0 && entry < from) indices.unshift(entry);
  if (entry >= to) indices.push(entry);
  const navigate = (e, index) => {
    if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const dir = e.key === "ArrowUp" || e.key === "End" ? -1 : 1;
    let next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : index + dir;
    while (next >= 0 && next < items.length && !available(items[next])) next += dir;
    if (next < 0 || next >= items.length || next === index) return;
    pendingFocus.current = rowKey(items[next]);
    setActive(pendingFocus.current);
  };
  const buttonProps = (it, index) => ({
    "data-event-index": index,
    tabIndex: index === entry ? 0 : -1,
    onFocus: () => setActive(rowKey(it)),
    onKeyDown: e => navigate(e, index),
  });
  const toggle = k => setCollapsed(c => { const x = new Set(c); x.has(k) ? x.delete(k) : x.add(k); return x; });
  const idle = !S.sim || (!total && !S.sim.actions.length);
  return <div className="sim-table">
    {entry >= 0 && <p id="simEventKeys" className="sim-event-keys">Use ↑ and ↓ to move between events, Home or End to jump, and Enter or Space to activate.</p>}
    <div id="simEvents" className="sim-body" role="table" aria-label="Recorded frames" aria-describedby={entry >= 0 ? "simEventKeys" : undefined}
      aria-rowcount={items.length + 1} aria-colcount={6} data-rows={rowsN} data-total={total} ref={box}
      onScroll={e => { const top = e.currentTarget.scrollTop; setView(v => ({...v, top})); }}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setActive(null); }}>
      <div className="sim-row sim-th" role="row" aria-rowindex={1}><span role="columnheader" aria-label="Frame number">#</span><span role="columnheader">t (ms)</span><span role="columnheader">From</span><span role="columnheader">To</span><span role="columnheader">Protocol</span><span role="columnheader">Summary</span></div>
      {items.length > 0 &&
      <div className="sim-rows" role="rowgroup" style={{height: items.length * ROW}}>
        {indices.map(index => {
          const it = items[index], y = index * ROW;
          if (it.head) {
            const open = !collapsed.has(it.key), r = it.a.result, bad = r && !(r.ok || r.reached || it.a.action.do === "udpBurst") && ["ping", "traceroute", "dns", "dhcp", "tcp"].includes(it.a.action.do);
            const content = <>
              <span className="caret" aria-hidden="true">{it.shownN > 0 && (open ? "▾" : "▸")}</span>
              <b>{it.k < 0 ? it.a.summary : `${it.k + 1}. ${it.a.summary}`}</b>{bad && <span className="bad" role="img" aria-label="Failed">✘</span>}
              <small>{it.total === 0 ? "no frames on the wire" : it.shownN === it.total ? `${it.total} frame${it.total === 1 ? "" : "s"}` : `${it.shownN} of ${it.total} frames`}</small>
            </>;
            return <div key={it.key} className="sim-group" role="row" aria-rowindex={index + 2} data-action={it.k} style={{top: y}}>
              <div role="cell" aria-colspan={6}>{it.shownN > 0 ?
                <button type="button" className="event-button sim-group-label" {...buttonProps(it, index)} aria-expanded={open} onClick={() => toggle(it.key)}>{content}</button> :
                <span className="sim-group-label">{content}</span>}</div>
            </div>;
          }
          const st = S.sim.steps[it.i], on = it.i === S.step;
          return <div key={it.i} className={`sim-row sim-ev${on ? " current" : ""}${st.lost ? " lost" : ""}`} role="row" aria-rowindex={index + 2} data-step={it.i} style={{top: y}} title={st.desc}>
            <span role="cell" className="num"><button type="button" className="event-button frame-jump" {...buttonProps(it, index)}
              aria-current={on ? "step" : undefined} aria-label={`Frame ${it.i + 1}, ${kindName(st.kind)}, ${st.from} → ${st.to}: ${st.desc}${st.lost ? ", lost on arrival" : ""}`}
              onClick={() => browse(it.i)}>{it.i + 1}</button></span><span role="cell" className="num">{relMs(it.t0, st)}</span>
            <span role="cell" className="dev">{st.from} <small>{st.fromIf}</small></span><span role="cell" className="dev">{st.to} <small>{st.toIf}</small></span>
            <span role="cell" className="proto"><i style={{background: pktVar(st.kind)}} />{kindName(st.kind)}</span>
            <span role="cell" className="sum">{on && "✓ "}{isFollowedFrame(S, st) && <TestBadge />}{st.desc}{st.lost && " · Lost on arrival"}</span>
          </div>;
        })}
      </div>}
    </div>
    {!items.length && <p className="hint pad">{idle ? "No frames yet." : S.onlyTest ? "No frames shown for this test." : "Every protocol is hidden. Turn some back on above."}</p>}
  </div>;
}

function StepDetail({S}) {
  const st = S.sim && S.sim.steps[S.step];
  if (!st) return <div id="simDetail" className="sim-detail"><h3>Current step</h3><p className="hint">{S.sim && S.sim.steps.length ? "Use Forward to capture the first frame, or select a frame in the event list." : "Nothing to step through."}</p></div>;
  const a = S.sim.actions[st.action], next = S.sim.steps[S.step + 1];
  const notes = st.notes.concat(a && (!next || next.action !== st.action) ? a.tail : []);
  const here = notes.filter(e => e.node === st.from), other = notes.filter(e => e.node !== st.from);
  return <div id="simDetail" className="sim-detail" aria-live={S.playing ? "off" : "polite"}>
    <div className="sd-head"><h3>Step {S.step + 1}</h3><span className="proto"><i style={{background: pktVar(st.kind)}} />{kindName(st.kind)}</span>
      {isFollowedFrame(S, st) && <TestBadge />}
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
  const MIN = 160, MAX = 640, STEP = 40;
  const [h, setH] = useState(() => { try { return Math.max(MIN, Math.min(MAX, +localStorage.getItem("studio-sim-h") || 250)); } catch { return 250; } });
  const save = v => { try { localStorage.setItem("studio-sim-h", String(v)); } catch { /* ignore */ } };
  const resize = delta => setH(cur => { const v = Math.max(MIN, Math.min(MAX, cur + delta)); save(v); return v; });   // buttons and arrow keys: the same resize as the drag
  const drag = e => {
    e.preventDefault(); const y0 = e.clientY, h0 = h; let last = h0;
    const move = ev => { last = Math.max(MIN, Math.min(MAX, h0 + (y0 - ev.clientY))); setH(last); };
    const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); save(last); };
    addEventListener("pointermove", move); addEventListener("pointerup", up);
  };
  return <div className="sim-dock">
    <div className="sim-resize">
      <div className="sim-grip" role="separator" aria-orientation="horizontal" aria-label="Height of the event list" aria-valuemin={MIN} aria-valuemax={MAX} aria-valuenow={h} aria-valuetext={`${h} pixels`} tabIndex={0}
        title="Drag, or press the up and down arrow keys, to resize" onPointerDown={drag}
        onKeyDown={e => { if (e.key === "ArrowUp") { e.preventDefault(); resize(STEP); } else if (e.key === "ArrowDown") { e.preventDefault(); resize(-STEP); } else if (e.key === "Home") { e.preventDefault(); resize(MIN - h); } else if (e.key === "End") { e.preventDefault(); resize(MAX - h); } }} />
      <span className="seg-group" role="group" aria-label="Resize the event list">
        <button type="button" id="simShorter" aria-label="Make the event list shorter" title="Make the event list shorter" disabled={h <= MIN} onClick={() => resize(-STEP)}>−</button>
        <button type="button" id="simTaller" aria-label="Make the event list taller" title="Make the event list taller" disabled={h >= MAX} onClick={() => resize(STEP)}>+</button>
      </span>
    </div>
    <div className="sim-split" style={{"--sim-h": `${h}px`}}><EventTable S={S} /><StepDetail S={S} /></div>
  </div>;
}
