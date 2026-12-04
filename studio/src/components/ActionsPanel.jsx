// The actions the run is made of, the "lose one segment" control, and the Realtime event list.
import {memo, useEffect, useRef, useState} from "react";
import {useStore, browse, shown, addLoss, addPdu, addEvent, addressesOf, hasTcpAction, lastActionEnd, setActionAt,
  startupWait, retryTest, toggleTestFollow, setOnlyTest, isFollowedFrame} from "../store.js";
import {kindName, pktVar, ms} from "../constants.js";

function LossControl({S}) {
  const ends = S.spec ? S.spec.links.flatMap(l => l.slice(0, 2)) : [];
  const [cable, setCable] = useState(""), [n, setN] = useState("3");
  const value = ends.includes(cable) ? cable : ends[0] || "";
  const off = !ends.length ? "Cable the network first: there is no cable end to lose a segment on." : !hasTcpAction(S) ? "There is no TCP action to act on. Add one first (Add PDU with TCP or HTTP, or a browser request): the loss is armed just before the first TCP action." : "";
  return <details id="lossBox" className="lossbox"><summary>Lose one segment</summary>
    <p className="hint">Arms a one-time loss before the first TCP action: the Nth data segment leaving this cable end is lost on arrival.</p>
    <label>Cable end <select id="lossCable" value={value} disabled={!!off} onChange={e => setCable(e.target.value)}>{ends.map((r, i) => <option key={i} value={r}>{r}</option>)}</select></label>
    <label>Data segment <input id="lossN" type="number" min="1" max="999" value={n} disabled={!!off} onChange={e => setN(e.target.value)} /></label>
    <button id="lossAdd" type="button" disabled={!!off} title={off || undefined} onClick={() => addLoss(value, n)}>Add to actions</button>
    {off && <p className="why-off" id="lossWhy" role="note">{off}</p>}
  </details>;
}

const PROTOS = [["ping", "Ping (ICMP echo)"], ["udp", "UDP datagram"], ["tcp", "TCP connection"], ["http", "HTTP GET (over TCP)"]];

function useTestEndpoints(S, ipv6) {
  const [src, setSrc] = useState(""), [dstKey, setDst] = useState("");
  const nodes = S.spec?.nodes.filter(n => n.kind !== "switch" || Object.keys(n.ifaces || {}).length) || [];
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
  const why = nodes.length < 2 ? "Add two devices with IP interfaces to send a ping." :
    !dst ? "Choose a source with an addressed destination." : "";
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
    {S.followedTest && <span className="quick-test" role="group" aria-label={`Following test ${S.followedTest.k + 1}`}>
      <button type="button" aria-pressed={S.onlyTest} onClick={() => setOnlyTest(!S.onlyTest)}>Only this test</button>
      <button type="button" onClick={() => toggleTestFollow(S.followedTest)}>Stop following</button>
    </span>}
  </>;
}

/** "Add PDU": one test packet from a device to another, appended to the actions and run. */
function PduControl({S}) {
  const [proto, setProto] = useState("ping"), [port, setPort] = useState("80"), [path, setPath] = useState("/");
  const {nodes, from, targets, dst, setSrc, setDst} = useTestEndpoints(S, proto === "ping");
  const off = nodes.length < 2 ? "Add two devices with IP interfaces to send a test." :
    !dst ? proto === "ping" ? "Choose a source with an addressed destination." : "Choose a destination with an IPv4 address for this protocol." : "";
  const needsPort = proto !== "ping", pick = p => { setProto(p); setPort(p === "http" ? "80" : p === "udp" ? "53" : "80"); };
  return <details id="pduBox" className="lossbox authoring"><summary>Add PDU</summary>
    <p className="hint">Sends one test packet. It is added to the actions, run, and played back like any other.</p>
    <label>From <select id="pduSrc" value={from ? from.name : ""} disabled={!from} onChange={e => setSrc(e.target.value)}>{nodes.map(n => <option key={n.name}>{n.name}</option>)}</select></label>
    <label>To <select id="pduDst" value={dst ? dst.key : ""} disabled={!!off} onChange={e => setDst(e.target.value)}>{targets.map(t => <option key={t.key} value={t.key}>{t.dev} ({t.ip})</option>)}</select></label>
    <label>Protocol <select id="pduProto" value={proto} onChange={e => pick(e.target.value)}>{PROTOS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>
    {needsPort && <label>Port <input id="pduPort" type="number" min="1" max="65535" value={port} disabled={!!off} onChange={e => setPort(e.target.value)} /></label>}
    {proto === "http" && <label>Path <input id="pduPath" value={path} disabled={!!off} onChange={e => setPath(e.target.value)} /></label>}
    <button id="pduAdd" type="button" disabled={!!off} title={off || undefined} onClick={() => addPdu({src: from.name, dst: dst.ip, destination: dst.dev, proto, port, path})}>Add to actions</button>
    {off && <p className="why-off" id="pduWhy" role="note">{off}</p>}
  </details>;
}

/** Scheduled events: wait, or a cable end down or up at a simulated time. */
function EventControl({S}) {
  const ends = S.spec ? S.spec.links.flatMap(l => l.slice(0, 2)) : [];
  const [kind, setKind] = useState("down"), [end, setEnd] = useState(""), [at, setAt] = useState(""), [secs, setSecs] = useState("10");
  const value = ends.includes(end) ? end : ends[0] || "", from = lastActionEnd(S);
  const off = kind !== "wait" && !ends.length ? "Cable the network first: there is no cable end to take down." : "";
  return <details id="eventBox" className="lossbox authoring"><summary>Scheduled event</summary>
    <p className="hint">Wait, or take a cable end down or up at a time. Events run in order after the actions above (the last one ends at t = {+from.toFixed(2)} s).</p>
    <label>Event <select id="evKind" value={kind} onChange={e => setKind(e.target.value)}><option value="down">Link down</option><option value="up">Link up</option><option value="wait">Wait</option></select></label>
    {kind === "wait" ? <label>Seconds <input id="evSecs" type="number" min="0.1" step="any" value={secs} onChange={e => setSecs(e.target.value)} /></label> : <>
      <label>Cable end <select id="evEnd" value={value} disabled={!!off} onChange={e => setEnd(e.target.value)}>{ends.map((r, i) => <option key={i} value={r}>{r}</option>)}</select></label>
      <label>At time (s) <input id="evAt" type="number" min="0" step="any" placeholder={`now (after t = ${+from.toFixed(2)})`} value={at} disabled={!!off} onChange={e => setAt(e.target.value)} /></label></>}
    <button id="evAdd" type="button" disabled={!!off} title={off || undefined} onClick={() => addEvent({kind, end: value, at, seconds: secs})}>Add to actions</button>
    {off && <p className="why-off" role="note">{off}</p>}
  </details>;
}

/** One line for an action of the script. */
const label = a => a.do === "wait" ? `wait ${a.seconds} s` : a.do === "link" ? `cable ${a.end} ${a.up ? "up" : "down"}` : `${a.do}${a.src ? " " + a.src : ""}${a.dst ? " → " + a.dst : ""}${a.port ? ":" + a.port : ""}`;
const secs = t => +Number(t).toFixed(2);

/** Start times: each action of the script can say when it starts (seconds of network time); empty = after the previous action ends (the first one: once the network has settled). */
function StartTimes({S}) {
  const [draft, setDraft] = useState({});
  if (!S.actions.length) return null;
  const ran = new Set(S.sim ? S.sim.actions.map(r => r.action) : []);
  const commit = k => { const text = draft[k]; if (text === undefined) return; if (setActionAt(k, text)) setDraft(d => { const {[k]: _, ...rest} = d; return rest; }); };
  return <details id="startBox" className="lossbox authoring"><summary>Start times</summary>
    <p className="hint">Each action may start at a time you choose (seconds of network time). Empty: it starts when the action before it ends; the first one waits for the network to settle (t = {secs(S.sim?.scriptStart || 0)} s).</p>
    <ol className="starts">{S.actions.map((a, k) => <li key={k}>
      <label>{k + 1}. {label(a)} <input id={`at${k}`} type="number" min="0" step="any" placeholder="after the previous" value={draft[k] ?? (a.at ?? "")} aria-label={`Start time of action ${k + 1}`}
        onChange={e => setDraft(d => ({...d, [k]: e.target.value}))} onBlur={() => commit(k)} onKeyDown={e => { if (e.key === "Enter") commit(k); }} /></label>
      {ran.has(a) && <small> already ran: a change applies the next time the lab opens</small>}
    </li>)}</ol>
  </details>;
}

export function Actions() {
  const S = useStore(), sim = S.sim, st = sim && sim.steps[S.step];
  return <section>
    <h2>Actions</h2>
    <ol id="actions" className="actions">
      {!sim || (!sim.actions.length && !sim.scheduled) ? <li className="hint">No actions yet. Send a test packet or open an actions file.</li> : sim.actions.map((a, k) => {
        const ok = a.result && (a.result.ok || a.result.reached || a.action.do === "udpBurst");
        const neutral = !["ping", "traceroute", "dns", "dhcp", "tcp"].includes(a.action.do);   // wait, link, reads: nothing that can fail
        const n = a.count ?? (a.last - a.first + 1);   // a PDU in flight counts its own frames: other traffic is interleaved with them
        const wait = startupWait(S, a);
        const current = st?.action === k;
        return <li key={k} data-action={k} data-pending={a.pending ? "1" : undefined} className={current ? "current" : ""}>
          <button type="button" className="event-button action-jump" aria-current={current ? "step" : undefined} onClick={() => browse(a.last >= a.first ? a.first : -1)}>
            {neutral && !a.pending ? <span aria-hidden="true">•</span> :
              <span className={a.pending || ok ? "ok" : "bad"} role="img" aria-label={a.pending ? "In progress" : ok ? "Succeeded" : "Failed"}>{a.pending ? "…" : ok ? "✔" : "✘"}</span>} <span>{a.summary}</span>
            <small>{`${a.start !== undefined ? `started at t = ${secs(a.start)} s, ` : ""}${n > 0 ? `${n} frame${n === 1 ? "" : "s"}` : "no frames"}${a.lost ? `, ${a.lost} lost on a lossy cable` : ""}`}{current && " · Current action"}</small>
          </button>
          {wait !== null && <small>Ports were still starting. {wait ? `Try again in about ${wait} s of network time.` : "You can try again now."}</small>}
          {a.test && <span className="test-actions">
            <button type="button" aria-pressed={S.followedTest === a} onClick={() => toggleTestFollow(a)}>Follow this test</button>
            {wait !== null && <button type="button" onClick={() => retryTest(a)}>Retry test</button>}
          </span>}
        </li>;
      })}
      {sim && sim.scheduled > 0 && <li className="hint" data-scheduled={sim.scheduled}>{sim.scheduled} scripted action{sim.scheduled === 1 ? "" : "s"} still to start:
        {" "}{sim.waiting.map(w => `${label(w.action)} ${w.at !== null ? `at t = ${secs(w.at)} s` : w.i === 0 ? `at t = ${secs(sim.scriptStart)} s (once the network has settled)` : "after the one before it ends"}`).join("; ")}.</li>}
      {sim && sim.dropped > 0 && <li className="hint">{sim.dropped.toLocaleString("en-US")} older frames were dropped from the ring buffer (it keeps the newest {sim.steps.length.toLocaleString("en-US")}).</li>}
    </ol>
    <StartTimes S={S} />
    <PduControl S={S} />
    <EventControl S={S} />
    <LossControl S={S} />
  </section>;
}

const EVENT_CAP = 1500;
const Rows = memo(function Rows({sim, hidden, current, followedTest, onlyTest}) {
  const view = {hidden, followedTest, onlyTest}, rows = sim.steps.filter(st => shown(view, st));
  return <>
    {rows.slice(-EVENT_CAP).map(st => <button type="button" key={st.i} className={`event-button ev${st.i === current ? " current" : ""}`} data-step={st.i}
      aria-current={st.i === current ? "step" : undefined}
      aria-label={`Frame ${st.i + 1}, ${ms(st.t)}, ${kindName(st.kind)}, ${st.from} → ${st.to}: ${st.desc}${st.lost ? ", lost on arrival" : ""}`}
      onClick={() => browse(st.i)}>
      <span>{st.i + 1}{st.i === current && " ✓"}</span><span>{ms(st.t)}</span>
      <span>{isFollowedFrame(view, st) && <TestBadge />}<span className="k" style={{color: pktVar(st.kind)}}>{kindName(st.kind)}</span> {`${st.from} → ${st.to}: ${st.desc}`}{st.lost && " · Lost on arrival"}</span>
    </button>)}
    {rows.length > EVENT_CAP && <p className="hint">Showing the newest {EVENT_CAP}; hide some protocols to see the rest.</p>}
  </>;
});

/** One button per frame that passes the filter. */
export function EventList() {
  const S = useStore(), box = useRef(null), steps = S.sim ? S.sim.steps : [];
  useEffect(() => {
    const el = box.current;
    if (el && !el.contains(document.activeElement)) el.querySelector(".ev.current")?.scrollIntoView({block: "nearest"});
  }, [S.step]);
  const count = steps.filter(st => shown(S, st)).length;
  if (S.mode === "sim") return null;   // Simulation mode docks its own (virtualized) event table under the map
  return <section>
    <h2>Event list <small id="evCount">{steps.length ? `${count} of ${steps.length}` : ""}</small></h2>
    <div id="events" className="events" role="group" aria-label="Frames on the wire" ref={box}>
      {count ? <Rows sim={S.sim} hidden={S.hidden} current={S.step} followedTest={S.followedTest} onlyTest={S.onlyTest} /> : <p className="hint">No frames shown.</p>}
    </div>
  </section>;
}
