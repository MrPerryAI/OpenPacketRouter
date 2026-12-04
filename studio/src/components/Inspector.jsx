// The PDU inspector: a floating window for one frame (opened by clicking its envelope on the map, or the frame line in the
// step text). OSI layer cards decoded from the frame, the engine's reason, and the raw frame object.
import {useEffect, useLayoutEffect, useRef, useState} from "react";
import {useStore, getState, closeInspector, followInspector, openInspector, toggleTestFollow, isFollowedFrame} from "../store.js";
import {kindName, pktVar, ms} from "../constants.js";
import {decodeStep, decisions} from "../pdu.js";
import {processing} from "../../../engine/src/layers.js";
import {TestBadge} from "./ActionsPanel.jsx";

/** What a device does with the frame, layer by layer (engine/src/layers.js): at the sender (out) and at the receiver (in). */
function Processing({st, spec}) {
  if (!st.frame) return <p className="hint">Details of this frame were not kept: it is an older frame, or it was part of a burst of traffic (the newest frames keep them).</p>;
  const kind = name => (spec.nodes.find(n => n.name === name) || {}).kind;
  const p = processing(st.frame, {from: st.from, to: st.to, fromKind: kind(st.from), toKind: kind(st.to), lost: !!st.lost, fromIf: st.fromIf, toIf: st.toIf});
  const side = (title, layers, id) => <div className="osi-side" data-side={id}><h4>{title}</h4>{layers.map(l => <section key={l.layer} className="osi-step" data-layer={l.layer}><b>{l.layer === 7 ? "L7" : `L${l.layer}`} · {l.title.replace(/^Layer \d · /, "")}</b><ul>{l.lines.map((t, i) => <li key={i}>{t}</li>)}</ul></section>)}</div>;
  return <div className="osi-proc">{side(`Out at ${st.from}`, p.out, "out")}{side(`In at ${st.to}`, p.in, "in")}</div>;
}

function Card({c}) {
  return <section className={`layer l${c.layer} ${c.id}`} data-layer={c.layer}>
    <h4><span className="lno">{c.layer === 7 ? "L7" : `L${c.layer}`}</span>{c.title.replace(/^(Layer \d|Application) · /, "")}</h4>
    {c.rows.length > 0 && <dl>{c.rows.map(([k, v], i) => <div key={i}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
    {c.text && <pre className="layer-text">{c.text}</pre>}
  </section>;
}

export default function Inspector() {
  const S = useStore(), ref = useRef(null), [pos, setPos] = useState(null), open = !!S.inspect;
  useEffect(() => {   // the frame line in the step text opens it too; Escape closes it
    const click = e => { const f = e.target.closest && e.target.closest("#reason .frame"); if (f && getState().step >= 0) openInspector(); };
    const key = e => { if (e.key === "Escape" && getState().inspect && !(e.target.closest && e.target.closest("input, textarea"))) closeInspector(); };
    document.addEventListener("click", click); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("click", click); document.removeEventListener("keydown", key); };
  }, []);
  const shown = open && !!S.sim, opener = useRef(null);
  useLayoutEffect(() => {   // focus moves into the inspector when it opens and back to where it was when it closes
    const box = ref.current;
    if (shown && box) {
      if (!box.contains(document.activeElement)) opener.current = document.activeElement;
      box.querySelector(".pdu-close")?.focus({preventScroll: true});
      return () => {
        const back = opener.current; opener.current = null;
        if ((box.contains(document.activeElement) || document.activeElement === document.body) && back?.isConnected) back.focus({preventScroll: true});
      };
    }
  }, [shown]);
  if (!shown) return null;
  const pinned = S.inspect.pin, idx = pinned ?? S.step, st = S.sim.steps[idx];
  const drag = e => {
    if (e.target.closest("button")) return;
    const r = ref.current.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
    const move = ev => setPos({left: Math.max(0, Math.min(innerWidth - 120, ev.clientX - dx)), top: Math.max(0, Math.min(innerHeight - 40, ev.clientY - dy))});
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
  };
  const escapeKey = e => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); closeInspector(); } };
  const style = pos ? {left: pos.left, top: pos.top, right: "auto"} : undefined;
  if (!st) return <aside className="pdu" ref={ref} style={style} role="dialog" aria-label="Frame inspector" onKeyDown={escapeKey}>
    <header onPointerDown={drag}><b>Frame inspector</b><button className="pdu-close" aria-label="Close the inspector" onClick={closeInspector}>✕</button></header>
    <p className="pdu-empty">No frame yet. Press ▶ or → to put one on the wire, then click its envelope.</p></aside>;
  const a = S.sim.actions[st.action], notes = decisions(S.sim, idx), prev = S.sim.steps[idx - 1];
  const layers = decodeStep(st, S.spec);
  return <aside className="pdu" ref={ref} style={style} role="dialog" aria-label="Frame inspector" onKeyDown={escapeKey} data-step={idx}>
    <header onPointerDown={drag}>
      <span className="pdu-kind" style={{"--c": pktVar(st.kind)}}>{kindName(st.kind)}</span>
      <b className="pdu-route">{st.from}:{st.fromIf} <i>→</i> {st.to}:{st.toIf}</b>
      <button className="pdu-close" aria-label="Close the inspector" onClick={closeInspector}>✕</button>
      <div className="pdu-meta">step {idx + 1} of {S.sim.steps.length}{S.sim.dropped ? ` (+${S.sim.dropped} dropped)` : ""} · {a ? `action ${st.action + 1} · t = ${ms(st.t - (S.sim.steps[a.first]?.t ?? st.t))}` : `network activity · t = ${st.t.toFixed(3)} s`}
        {isFollowedFrame(S, st) && <TestBadge />}
        {a?.test && <button className="pdu-follow test-follow" type="button" aria-pressed={S.followedTest === a} onClick={() => toggleTestFollow(a)}>Follow this test</button>}
        {pinned !== null && pinned !== S.step && <button className="pdu-follow" onClick={followInspector}>follow playback</button>}
        {st.lost && <b className="lostmark"> · lost on arrival</b>}</div>
    </header>
    <div className="pdu-body">
      <div className="pdu-desc">{st.desc}</div>
      <h3>OSI layers</h3>
      <div className="layers">{layers.map(c => <Card key={c.id} c={c} />)}</div>
      <h3>What the devices did with it</h3>
      <Processing st={st} spec={S.spec} />
      <h3>Why this frame was sent</h3>
      <div className="pdu-why">{notes.length ? <ul>{notes.map((e, i) => <li key={i} className={e.node === st.from ? "mine" : ""}><span className="who">{e.node}</span> {e.detail}</li>)}</ul>
        : <p>{prev && prev.t === st.t && prev.from === st.from ? "Same decision as the frame before: the device sent it out of another port at the same moment." : "The engine recorded no decision text for this frame."}</p>}</div>
      <details className="pdu-raw"><summary>Raw fields</summary>
        <pre>{st.frame ? JSON.stringify(st.frame, null, 2) : "(no frame recorded)"}</pre></details>
    </div>
  </aside>;
}
