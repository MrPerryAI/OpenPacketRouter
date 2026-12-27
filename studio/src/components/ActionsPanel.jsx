// The actions the run is made of, the "lose one segment" control, and the Realtime event list.
import {actionLabel, failedRun} from "../sim.js";
import {memo, useEffect, useRef, useState} from "react";
import {useStore, listedActions, browse, shown, addLoss, addPdu, addEvent, addressesOf, hasTcpAction, showActionsHint, setActionAt, actionNumber,
  startupWait, retryTest, restartSimulation, toggleTestFollow, setOnlyTest, isFollowedFrame} from "../store.js";
import {actionId} from "../live/identity.js";
import {kindName, pktVar, ms} from "../constants.js";
import {lostText} from "../pdu.js";

function LossControl({S}) {
  const ends = S.spec ? S.spec.links.flatMap(l => l.slice(0, 2)) : [];
  const [cable, setCable] = useState(""), [n, setN] = useState("3");
  const value = ends.includes(cable) ? cable : ends[0] || "";
  const off = !ends.length ? "Connect a cable first." : !hasTcpAction(S) ? "Add a TCP connection or HTTP request first." : "";
  return <details id="lossBox" className="lossbox"><summary>Lose one segment</summary>
    <p className="hint">Drop the Nth data segment sent from this cable end, once.</p>
    <label>Cable end <select id="lossCable" value={value} disabled={!!off} onChange={e => setCable(e.target.value)}>{ends.map((r, i) => <option key={i} value={r}>{r}</option>)}</select></label>
    <label>Segment number <input id="lossN" type="number" min="1" max="999" value={n} disabled={!!off} onChange={e => setN(e.target.value)} /></label>
    <button id="lossAdd" type="button" disabled={!!off} title={off || undefined} onClick={() => addLoss(value, n)}>Add to actions</button>
    {off && <p className="why-off" id="lossWhy" role="note">{off}</p>}
  </details>;
}

const PROTOS = [["ping", "Ping (ICMP echo)"], ["udp", "UDP datagram"], ["tcp", "TCP connection"], ["http", "HTTP GET (over TCP)"], ["https", "HTTPS GET (over TCP)"]];

function useTestEndpoints(S, ipv6) {
  const [src, setSrc] = useState(""), [dstKey, setDst] = useState("");
  const nodes = S.spec?.nodes.filter(n => n.kind !== "hub" && (n.kind !== "switch" || Object.keys(n.ifaces || {}).length)) || [];
  const from = nodes.find(n => n.name === src) || nodes[0];
  const targets = nodes.filter(n => n !== from).flatMap(n => addressesOf(n.name, S, from?.name)
    .filter(a => ipv6 || !a.ip.includes(":"))
    .map(a => ({key: `${n.name}|${a.iface}|${a.ip}`, dev: n.name, ip: a.ip})));
  return {nodes, from, targets, dst: targets.find(t => t.key === dstKey) || targets[0], setSrc, setDst};
}

export function TestBadge() { return <b className="test-badge">This test</b>; }

/** The one quick-ping control, in the playback bar next to the mode switch (Realtime and Simulation), so it is on screen at laptop heights.
 *  Pick the two ends (IPv4 and IPv6 addresses), Send test packet, then Follow this test / Only this test. Native form controls: Tab, Enter. */
export function QuickPing({S}) {
  const {nodes, from, targets, dst, setSrc, setDst} = useTestEndpoints(S, true);
  const why = !dst ? "Give another device an IP address to send a ping." : "";
  return <>
    <form className="quick-test" aria-label="Quick ping" onSubmit={e => {
      e.preventDefault();
      if (dst) addPdu({src: from.name, dst: dst.ip, destination: dst.dev, proto: "ping"});
    }}>
      <label>From <select value={from?.name || ""} disabled={!from} onChange={e => setSrc(e.target.value)}>
        {nodes.map(n => <option key={n.name}>{n.name}</option>)}
      </select></label>
      <label>To <select value={dst?.key || ""} disabled={!dst} onChange={e => setDst(e.target.value)}>
        {!dst && <option value="">No address available</option>}
        {targets.map(t => <option key={t.key} value={t.key}>{t.dev} ({t.ip})</option>)}
      </select></label>
      <button type="submit" id="testPacket" className="test-packet" disabled={!!why} aria-describedby={why ? "quickTestWhy" : undefined}>Send test packet</button>
      {why && <small id="quickTestWhy">{why}</small>}
    </form>
    {S.followedTest && <span className="quick-test" role="group" aria-label={`Following test ${actionNumber(S, S.followedTest)}`}>
      <button type="button" aria-pressed={S.onlyTest} onClick={() => setOnlyTest(!S.onlyTest)}>Only this test</button>
      <button type="button" onClick={() => toggleTestFollow(S.followedTest)}>Stop following</button>
    </span>}
  </>;
}

/** Send a packet from one device to another and record it in Actions. */
function PduControl({S}) {
  const [proto, setProto] = useState("ping"), [port, setPort] = useState("80"), [path, setPath] = useState("/");
  const {nodes, from, targets, dst, setSrc, setDst} = useTestEndpoints(S, proto === "ping");
  const off = dst ? "" : proto === "ping" ? "Give another device an IP address to send a ping." :
    "Give another device an IPv4 address to use this protocol.";
  const needsPort = proto !== "ping", pick = p => { setProto(p); setPort(p === "https" ? "443" : p === "udp" ? "53" : "80"); };
  return <details id="pduBox" className="lossbox authoring"><summary>Send a packet</summary>
    <label>From <select id="pduSrc" value={from ? from.name : ""} disabled={!from} onChange={e => setSrc(e.target.value)}>{nodes.map(n => <option key={n.name}>{n.name}</option>)}</select></label>
    <label>To <select id="pduDst" value={dst ? dst.key : ""} disabled={!!off} onChange={e => setDst(e.target.value)}>{targets.map(t => <option key={t.key} value={t.key}>{t.dev} ({t.ip})</option>)}</select></label>
    <label>Protocol <select id="pduProto" value={proto} onChange={e => pick(e.target.value)}>{PROTOS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>
    {needsPort && <label>Port <input id="pduPort" type="number" min="1" max="65535" value={port} disabled={!!off} onChange={e => setPort(e.target.value)} /></label>}
    {proto.startsWith("http") && <label>Path <input id="pduPath" value={path} disabled={!!off} onChange={e => setPath(e.target.value)} /></label>}
    <button id="pduAdd" type="button" disabled={!!off} title={off || undefined} onClick={() => addPdu({src: from.name, dst: dst.ip, destination: dst.dev, proto, port, path})}>Send</button>
    {off && <p className="why-off" id="pduWhy" role="note">{off}</p>}
  </details>;
}

/** Scheduled events: wait, or a cable end down or up at a simulated time. */
function EventControl({S}) {
  const ends = S.spec ? S.spec.links.flatMap(l => l.slice(0, 2)) : [];
  const [kind, setKind] = useState("down"), [end, setEnd] = useState(""), [at, setAt] = useState(""), [seconds, setSeconds] = useState("10");
  const value = ends.includes(end) ? end : ends[0] || "";
  const last = S.sim?.actions.findLast(a => !a.pending);
  const off = kind !== "wait" && !ends.length ? "Connect two devices with a cable first." : "";
  return <details id="eventBox" className="lossbox authoring"><summary>Scheduled event</summary>
    <label>Event <select id="evKind" value={kind} onChange={e => setKind(e.target.value)}><option value="down">Link down</option><option value="up">Link up</option><option value="wait">Wait</option></select></label>
    {kind === "wait" ? <label>Seconds <input id="evSecs" type="number" min="0.1" step="any" value={seconds} onChange={e => setSeconds(e.target.value)} /></label> : <>
      <label>Cable end <select id="evEnd" value={value} disabled={!!off} onChange={e => setEnd(e.target.value)}>{ends.map((r, i) => <option key={i} value={r}>{r}</option>)}</select></label>
      <label>Start time (s) <input id="evAt" type="number" min="0" step="any" placeholder="After the last action" value={at} disabled={!!off} onChange={e => setAt(e.target.value)} /></label>
      {!off && last && <p className="hint">Last action ends at {secs(last.end)} s.</p>}</>}
    <button id="evAdd" type="button" disabled={!!off} title={off || undefined} onClick={() => addEvent({kind, end: value, at, seconds})}>Add to actions</button>
    {off && <p className="why-off" role="note">{off}</p>}
  </details>;
}

const secs = t => +Number(t).toFixed(2);

// Completed summaries already describe the outcome. Give in-flight actions the same wording in both lists.
export function actionSummary(a) {
  if (a.pending) return `${actionLabel(a.action)} · In progress`;
  if ((a.action.do === "ping" || a.action.do === "tcp") && a.result?.error === "timeout") {
    return `${actionLabel(a.action)} · Timed out`;
  }
  if (a.action.do === "ping" && a.result?.ok && a.result.from && a.result.rtt_ms !== undefined) {
    return `${actionLabel(a.action)} · Reply from ${a.result.from} in ${a.result.rtt_ms} ms`;
  }
  return a.summary;
}

/** Start times: each action of the script can say when it starts (seconds of network time); empty = after the previous action ends (the first one: once the network has settled). */
function StartTimes({S}) {
  const [draft, setDraft] = useState({});
  if (!S.actions.length) return null;
  const ran = new Set(S.sim?.actions.filter(r => !r.pending).map(r => actionId(r.action)));
  const commit = k => { const text = draft[k]; if (text === undefined) return; if (setActionAt(k, text)) setDraft(d => { const {[k]: _, ...rest} = d; return rest; }); };
  return <details id="startBox" className="lossbox authoring"><summary>Start times</summary>
    <p className="hint">Leave blank to start after the previous action. The first action waits for the network to settle ({secs(S.sim?.scriptStart || 0)} s).</p>
    <ol className="starts">{S.actions.map((a, k) => <li key={k}>
      <label>{k + 1}. {actionLabel(a)} <input id={`at${k}`} type="number" min="0" step="any" placeholder="After the previous action" value={draft[k] ?? (a.at ?? "")} aria-label={`Start time of action ${k + 1} (s)`}
        onChange={e => setDraft(d => ({...d, [k]: e.target.value}))} onBlur={() => commit(k)} onKeyDown={e => { if (e.key === "Enter") commit(k); }} /></label>
      {ran.has(actionId(a)) && <small>Applies when you reopen the lab.</small>}
    </li>)}</ol>
  </details>;
}

export function Actions() {
  const S = useStore(), sim = S.sim, listed = listedActions(S), st = sim && sim.steps[S.step];
  return <section>
    <h2>Actions</h2>
    {showActionsHint(S) && <p className="hint">These actions run automatically as network time passes. You can watch them here without typing any commands.</p>}
    {(!sim || (!listed.length && !sim.scheduled)) && <p className="hint">No actions yet. Send a test packet or open an actions file.</p>}
    {failedRun(listed, sim?.scheduled) && <div className="run-again">
      <button type="button" id="runAgain" onClick={restartSimulation}>Run the actions again</button>
      <p className="hint">The network starts again from 0 s with your settings.</p>
    </div>}
    <ol id="actions" className="actions" role="list">
      {listed.map(a => {   // an action keeps its number: the frame details and playback use it too
        const k = a.k;
        const n = a.count ?? (a.last - a.first + 1);   // a PDU in flight counts its own frames: other traffic is interleaved with them
        const wait = startupWait(S, a);
        const current = st?.action === k;
        return <li key={k} data-action={k} data-pending={a.pending ? "1" : undefined} className={current ? "current" : ""}>
          <button type="button" className="event-button action-jump" aria-current={current ? "step" : undefined} onClick={() => browse(a.last >= a.first ? a.first : -1)}>
            <span className="action-number">{actionNumber(S, a)}</span>
            <span>{actionSummary(a)}
              <small>{a.start !== undefined && `Started at ${secs(a.start)} s · `}{n > 0 ? `${n} frame${n === 1 ? "" : "s"}` : "No frames"}{a.lost ? ` · ${a.lost} lost on arrival` : ""}{current && " · Current action"}</small>
            </span>
          </button>
          {(wait !== null || a.test) && <div className="action-options">
            {wait !== null && <small>Ports were still starting. {wait ? `Try again in about ${wait} s of network time.` : "You can try again now."}</small>}
            {a.test && <span className="test-actions">
              <button type="button" aria-pressed={S.followedTest === a} onClick={() => toggleTestFollow(a)}>Follow this test</button>
              {wait !== null && <button type="button" onClick={() => retryTest(a)}>Retry test</button>}
            </span>}
          </div>}
        </li>;
      })}
    </ol>
    {sim && sim.scheduled > 0 && <p className="hint waiting-actions" data-scheduled={sim.scheduled}>
      <b>{sim.scheduled} {sim.scheduled === 1 ? "action" : "actions"} waiting to start.</b>
      {sim.waiting.map(w => <span key={w.i}>{actionLabel(w.action)} {w.at !== null ? `at ${secs(w.at)} s` : w.i === 0 ? `at ${secs(sim.scriptStart)} s (after the network settles)` : "after the previous action"}</span>)}
    </p>}
    <StartTimes S={S} />
    <PduControl S={S} />
    <EventControl S={S} />
    <LossControl S={S} />
  </section>;
}

const EVENT_CAP = 1500;
/** One frame's line. A running network publishes many times a second and most lines stay as they were: only the others are drawn
 *  again. `i`, `lost` and `collided` are the parts of a recorded step that can change after it is recorded. */
const Row = memo(function Row({st, i, current, followed}) {
  return <li role="listitem"><button type="button" className={`event-button ev${current ? " current" : ""}`} data-step={i}
    aria-current={current ? "step" : undefined}
    aria-label={`Frame ${i + 1}, ${ms(st.t)}, ${kindName(st.kind)}, ${st.from} → ${st.to}: ${st.desc}${st.lost ? `, ${lostText(st).toLowerCase()}` : ""}`}
    onClick={() => browse(st.i)}>
    <span>{i + 1}</span><span>{ms(st.t)}</span>
    <span>{followed && <TestBadge />}<span className="proto"><i style={{background: pktVar(st.kind)}} />{kindName(st.kind)}</span> {`${st.from} → ${st.to}: ${st.desc}`}{st.lost && ` · ${lostText(st)}`}</span>
  </button></li>;
});
const Rows = memo(function Rows({sim, hidden, current, followedTest, onlyTest, mode, capture}) {
  const view = {hidden, followedTest, onlyTest, mode, capture}, rows = sim.steps.filter(st => shown(view, st));
  // Stable frame ranges keep existing buttons mounted when the oldest row drops out.
  // The browser tracks visibility once per group instead of once per frame.
  const visible = rows.slice(-EVENT_CAP), groups = new Map();
  for (const st of visible) {
    const key = Math.floor(st.i / 32);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(st);
  }
  const recent = visible.at(-30)?.i ?? 0;
  return <>
    <div className="ev-head" aria-hidden="true"><span>Frame</span><span>Time</span><span>Summary</span></div>
    <div role="list">{[...groups].map(([key, group]) =>
      <ul key={key} className="event-rows" role="presentation"
        style={group.at(-1).i < recent ? {contentVisibility: "auto", containIntrinsicBlockSize: `auto ${group.length * 34}px`} : undefined}>
        {group.map(st => <Row key={st.i} st={st} i={st.i} lost={st.lost} collided={st.collided} current={st.i === current} followed={isFollowedFrame(view, st)} />)}
      </ul>)}</div>
  </>;
});

/** One button per frame that passes the filter. */
export function EventList() {
  const S = useStore(), box = useRef(null), steps = S.sim ? S.sim.steps : [];
  useEffect(() => {
    const el = box.current;
    if (!el || el.contains(document.activeElement)) return;
    const current = el.querySelector(".ev.current");
    if (!current) return;
    const header = el.querySelector(".ev-head").getBoundingClientRect();
    const row = current.getBoundingClientRect(), bottom = el.getBoundingClientRect().bottom;
    if (row.top < header.bottom) el.scrollTop += row.top - header.bottom;
    else if (row.bottom > bottom) el.scrollTop += row.bottom - bottom;
  }, [S.step]);
  const count = steps.filter(st => shown(S, st)).length;
  if (S.mode === "sim") return null;   // Simulation mode docks its own (virtualized) event table under the map
  return <section>
    <h2>Event list <small id="evCount">{steps.length ? `${count} of ${steps.length}` : ""}</small></h2>
    {count > EVENT_CAP && <p className="hint event-cap">Showing the newest {EVENT_CAP.toLocaleString("en-US")} matching frames. Filter by protocol to find earlier frames.</p>}
    <div id="events" className="events" role="group" aria-label="Frames on the wire" ref={box}>
      {count ? <Rows sim={S.sim} hidden={S.hidden} current={S.step} followedTest={S.followedTest} onlyTest={S.onlyTest} mode={S.mode} capture={S.capture} /> : <p className="hint">No frames shown.</p>}
    </div>
  </section>;
}
