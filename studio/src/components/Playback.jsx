// Player controls, protocol filters (with the legend) and the per-step decision text.
import {useEffect, useLayoutEffect, useRef} from "react";
import {arrowKeys} from "./roving.js";
import {useStore, shown, setFilter, setSpeed, setMode, togglePlay, stepForward, stepBack, toStart, followLive, fastForward, openInspector} from "../store.js";
import {KINDS, kindName, pktVar, ms} from "../constants.js";
import PauseNote from "./PauseNote.jsx";
import {SimControls, SimFilters, SimDock} from "./SimPanel.jsx";
import {QuickPing, actionSummary} from "./ActionsPanel.jsx";
import {lostText} from "../pdu.js";

/** Realtime (play the recording at a speed) or Simulation (step event by event). The choice persists. */
let refocusMode = false;   // the switch is drawn in a different place in each mode, so a keyboard change re-focuses the new copy
export function ModeSwitch({mode}) {
  const group = useRef(null);
  useLayoutEffect(() => {
    if (!refocusMode) return;
    refocusMode = false;
    group.current?.querySelector('[aria-checked="true"]')?.focus();
  }, []);
  const radio = (id, value, label) => <button type="button" id={id} role="radio" aria-checked={(mode === "sim") === (value === "sim")} tabIndex={(mode === "sim") === (value === "sim") ? 0 : -1}
    className={(mode === "sim") === (value === "sim") ? "on" : ""} onClick={() => setMode(value)}>{label}</button>;
  return <span className="mode-switch" role="radiogroup" aria-label="Playback mode" ref={group}
    onKeyDown={e => { if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) refocusMode = true; if (!arrowKeys(e, '[role="radio"]', {vertical: true, home: false})) refocusMode = false; }}>
    {radio("modeRealtime", "realtime", "Realtime")}
    {radio("modeSim", "sim", "Simulation")}
  </span>;
}

export function Legend({S}) {
  const present = new Set(S && S.sim ? S.sim.steps.map(st => st.kind) : []);   // only the protocols in this run: a 20-item key is noise
  return <div className="legend" id="legend">
    {KINDS.filter(k => present.has(k)).map(k => <span key={k}><i style={{background: pktVar(k)}} />{kindName(k)}</span>)}
    <span><i className="sw forwarding" style={{background: "var(--opr-forwarding)"}} />forwarding port</span>
    <span><i className="sw blocked" style={{background: "var(--opr-blocked)"}} />blocked port (cross)</span>
    <span><i className="sw learning" style={{background: "var(--opr-learning)"}} />listening / learning (bar)</span>
  </div>;
}

function Player({S}) {
  const n = S.sim ? S.sim.steps.length : 0, vis = n ? S.sim.steps.filter(st => shown(S, st)).length : 0;
  const counter = S.step >= 0 ? `Frame ${S.step + 1} / ${n}${vis < n ? ` · ${vis} shown` : ""}` : "";
  const c = S.clock;
  return <div className="player">
    <ModeSwitch mode={S.mode} />
    <QuickPing S={S} />
    <button id="first" title="First frame (Home)" onClick={toStart}>First frame</button>
    <button id="back" title="Back (Left Arrow)" onClick={stepBack}>Back</button>
    <button id="play" aria-label={S.playing ? "Pause" : "Play"} title={S.playing ? "Pause (Space)" : "Play (Space)"} onClick={togglePlay}>{S.playing ? "Pause" : "Play"}</button>
    <button id="step" title="Forward (Right Arrow)" onClick={stepForward}>Forward</button>
    <label className="speed">Speed <input type="range" id="speed" aria-label="Network speed (1x is real time)" min="-2" max="6" step="0.25" value={S.speedExp}
      onChange={e => setSpeed(e.target.value)} /><output id="speedOut">{`${+S.speed.toFixed(2)}×`}</output></label>
    <span className="seg-group" role="group" aria-label="Fast forward"><button type="button" id="ff10" title="Move the network 10 simulated seconds ahead at once" onClick={() => fastForward(10)}>+10 s</button>
      <button type="button" id="ff60" title="Move the network 60 simulated seconds ahead at once" onClick={() => fastForward(60)}>+60 s</button></span>
    <button type="button" id="liveBtn" className={S.follow ? "on" : ""} aria-pressed={S.follow} title="Follow the newest frame as the network runs" onClick={followLive}>Follow newest</button>
    <span id="netClock" className="counter" title="Simulated time of the running network">{`t = ${c.t.toFixed(1)} s${c.running ? "" : " (paused)"}${c.lagging ? " · running slower than real time (heavy traffic)" : ""}`}</span>
    {counter && <span id="counter" className="counter" aria-live={S.playing ? "off" : "polite"}>{counter}</span>}
  </div>;
}

function Filters({S}) {
  const count = {};
  for (const st of S.sim ? S.sim.steps : []) count[st.kind] = (count[st.kind] || 0) + 1;
  return <div id="filters" className="filters" role="group" aria-label="Show these protocols">
    {Object.keys(count).length > 0 && <b>Show</b>}
    {KINDS.filter(k => count[k]).map(k => <label key={k}>
      <input type="checkbox" data-kind={k} checked={!S.hidden.has(k)} onChange={e => setFilter(k, e.target.checked)} />
      <span className="proto"><i style={{background: pktVar(k)}} />{kindName(k)}</span> <span className="n">{count[k]}</span>
    </label>)}
  </div>;
}

/** What happened at the current frame: the action, the frame, and the engine's plain-English decisions that led to it. */
function Reason({S}) {
  const st = S.sim?.steps[S.step];
  if (!st) return <p id="reason" className="reason reason-empty" aria-live={S.playing ? "off" : "polite"}>{S.sim?.steps.length ? "No frame selected." : "No frames recorded yet."}</p>;
  const a = S.sim.actions[st.action], prev = S.sim.steps[S.step - 1], next = S.sim.steps[S.step + 1];
  const tail = a && (!next || next.action !== st.action) ? a.tail : [];
  const notes = st.notes.concat(tail);
  return <div id="reason" className="reason" aria-live={S.playing ? "off" : "polite"}>
    <div className="where">{a ? `Action ${st.action + 1}: ${actionSummary(a)} · t = ${ms(st.t - (S.sim.steps[a.first]?.t ?? st.t))}` : `Network activity (no action running) · t = ${st.t.toFixed(3)} s`}</div>
    <button type="button" className="frame" onClick={() => openInspector()}>
      <span className="proto"><i style={{background: pktVar(st.kind)}} />{kindName(st.kind)}</span>{" "}
      {`${st.from}:${st.fromIf} → ${st.to}${st.toIf ? `:${st.toIf}` : ""}`} · {st.desc}{st.lost && <> · <b className="lostmark">{lostText(st)}</b></>}
    </button>
    {notes.length ? <ul>{notes.map((e, i) => <li key={i} className={e.node === st.from ? "mine" : ""}><span className="who">{e.node}</span> {e.detail}</li>)}</ul>
      : prev && prev.t === st.t && prev.from === st.from ? <ul><li>(same decision as the frame before)</li></ul> : null}
  </div>;
}

function HistoryNotice({sim}) {
  const expired = !!sim?.dropped;
  // Announce the first expiry only. The exact counts stay readable as they update.
  return <>
    <span className="sr-only" role="status">{expired ? "Earlier frames are no longer listed." : ""}</span>
    {expired && <p id="capNotice" className="cap-notice">{sim.dropped.toLocaleString("en-US")} earlier frames are no longer listed. The newest {sim.steps.length.toLocaleString("en-US")} are available.</p>}
  </>;
}

export default function Playback() {
  const S = useStore();
  useEffect(() => { document.body.dataset.mode = S.mode; }, [S.mode]);   // CSS hook: Simulation mode shrinks the map and docks the event table below it
  const simulation = S.mode === "sim";
  return <>
    <PauseNote S={S} />
    {!simulation && <Legend S={S} />}
    <div className="play-dock">{simulation ? <SimControls S={S} lead={<><ModeSwitch mode={S.mode} /><QuickPing S={S} /></>} /> : <Player S={S} />}</div>
    {simulation ? <SimFilters S={S} /> : <Filters S={S} />}
    <HistoryNotice sim={S.sim} />
    {simulation ? <SimDock S={S} /> : <Reason S={S} />}
  </>;
}
