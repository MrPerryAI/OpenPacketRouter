// The actions the run is made of, the "lose one segment" control, and the Packet Tracer style event list.
import {memo, useEffect, useRef, useState} from "react";
import {useStore, stop, goto, shown, addLoss} from "../store.js";
import {kindName, pktVar, ms} from "../constants.js";

function LossControl({S}) {
  const ends = S.spec ? S.spec.links.flatMap(l => l.slice(0, 2)) : [];
  const [cable, setCable] = useState(""), [n, setN] = useState("3");
  const value = ends.includes(cable) ? cable : ends[0] || "";
  return <details id="lossBox" className="lossbox"><summary>Lose one segment</summary>
    <p className="hint">Arms a one-time loss before the first TCP action: the Nth data segment leaving this cable end is lost on arrival.</p>
    <label>Cable end <select id="lossCable" value={value} onChange={e => setCable(e.target.value)}>{ends.map((r, i) => <option key={i} value={r}>{r}</option>)}</select></label>
    <label>Data segment <input id="lossN" type="number" min="1" max="999" value={n} onChange={e => setN(e.target.value)} /></label>
    <button id="lossAdd" type="button" onClick={() => addLoss(value, n)}>Add to actions</button>
  </details>;
}

export function Actions() {
  const S = useStore(), sim = S.sim, st = sim && sim.steps[S.step];
  return <section>
    <h2>Actions</h2>
    <ol id="actions" className="actions">
      {!sim || !sim.actions.length ? <li className="hint">No actions: open an actions file to run something.</li> : sim.actions.map((a, k) => {
        const ok = a.result && (a.result.ok || a.result.reached || a.action.do === "udpBurst");
        const neutral = !["ping", "traceroute", "dns", "dhcp", "tcp"].includes(a.action.do);   // wait, link, reads: nothing that can fail
        const n = a.last - a.first + 1;
        return <li key={k} data-action={k} className={st && st.action === k ? "current" : ""} onClick={() => { stop(); goto(a.last >= a.first ? a.first : -1); }}>
          <span className={neutral ? "ok" : ok ? "ok" : "bad"}>{neutral ? "•" : ok ? "✔" : "✘"}</span> {a.summary}
          <small>{`${n > 0 ? `${n} frame${n === 1 ? "" : "s"}` : "no frames"}${a.lost ? `, ${a.lost} lost on a lossy cable` : ""}`}</small>
        </li>;
      })}
      {sim && sim.truncated && <li className="hint">Recording stopped at {sim.steps.length} frames (a loop that never ends).</li>}
    </ol>
    <LossControl S={S} />
  </section>;
}

const EVENT_CAP = 1500;
const Rows = memo(function Rows({steps, hidden, current}) {
  const rows = steps.filter(st => !hidden.has(st.kind));
  return <>
    {rows.slice(0, EVENT_CAP).map(st => <div key={st.i} className={`ev${st.i === current ? " current" : ""}`} data-step={st.i} role="option" aria-selected={st.i === current}
      onClick={() => { stop(); goto(st.i); }}>
      <span>{st.i + 1}</span><span>{ms(st.t)}</span>
      <span><span className="k" style={{color: pktVar(st.kind)}}>{kindName(st.kind)}</span> {`${st.from} → ${st.to}: ${st.desc}`}</span>
    </div>)}
    {rows.length > EVENT_CAP && <p className="hint">Showing the first {EVENT_CAP}; hide some protocols to see the rest.</p>}
  </>;
});

/** One row per frame that passes the filter. Click a row to jump to that frame. */
export function EventList() {
  const S = useStore(), box = useRef(null), steps = S.sim ? S.sim.steps : [];
  useEffect(() => { box.current?.querySelector(".ev.current")?.scrollIntoView({block: "nearest"}); }, [S.step]);
  const count = steps.filter(st => shown(S, st)).length;
  if (S.mode === "sim") return null;   // Simulation mode docks its own (virtualized) event table under the map
  return <section>
    <h2>Event list <small id="evCount">{steps.length ? `${count} of ${steps.length}` : ""}</small></h2>
    <div id="events" className="events" role="listbox" aria-label="Frames on the wire" ref={box}>
      {steps.length ? <Rows steps={steps} hidden={S.hidden} current={S.step} /> : <p className="hint">No frames yet.</p>}
    </div>
  </section>;
}
