// An IP phone's keypad: the line number, what the call is doing and how the last call sounded (engine/src/phonecall.js).
import {useState, useRef, useLayoutEffect} from "react";
import {useStore, runApplication} from "../../store.js";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "Delete", "0", "Call"];
const stateText = c => !c ? "No call" : c.state === "calling" ? `Calling ${c.number}` : c.state === "ringing" ? `Call from ${c.number}` : `Connected to ${c.number}, ${c.seconds} s`;

export default function Phone({n}) {
  const S = useStore(), p = S.an?.devices?.[n.name]?.phone;
  const [digits, setDigits] = useState(""), [error, setError] = useState("");
  const act = (op, number) => {
    const r = runApplication(n.name, {do: "phone", op, ...(number !== undefined ? {number} : {})});
    setError(r.ok ? "" : r.error);
    return r.ok;
  };
  const dial = () => { if (act("call", digits)) setDigits(""); };
  // The button that had the focus goes away when the call changes, so the focus moves to the next step. Read before the page is updated.
  const panel = useRef(null), had = useRef(false), stage = p?.call?.state ?? "idle";
  had.current = !!panel.current?.contains(document.activeElement);
  useLayoutEffect(() => { if (had.current) panel.current?.querySelector("[data-next]")?.focus(); }, [stage]);
  if (!p) return <p className="fp-hint">The phone is not running.</p>;
  const c = p.call, l = p.lastCall;
  return <div className="phone" data-keypad ref={panel}>
    <p>{p.number ? <>Line <strong>{p.number}</strong></> : "No line number"}</p>
    {!p.registered || !p.number ? <p className="fp-hint">{p.registration}</p> : null}
    <p className="phone-state" role="status">{stateText(c)}</p>
    {c ? <div className="phone-actions">
      {c.state === "ringing" && <><button data-next onClick={() => act("answer")}>Answer</button><button onClick={() => act("decline")}>Decline</button></>}
      {c.state !== "ringing" && <button data-next onClick={() => act("hangup")}>Hang up</button>}
    </div> : <form onSubmit={e => { e.preventDefault(); dial(); }}>
      <input data-next aria-label="Number to call" inputMode="numeric" maxLength={16} value={digits} onChange={e => setDigits(e.target.value.replace(/\D/g, ""))}/>
      <div className="phone-keys">{KEYS.map(k => <button key={k} type={k === "Call" ? "submit" : "button"}
        onClick={k === "Call" ? undefined : () => setDigits(d => k === "Delete" ? d.slice(0, -1) : (d + k).slice(0, 16))}>{k}</button>)}</div>
    </form>}
    {error && <p role="alert">{error}</p>}
    {l && <div className="phone-last">
      <p>Last call, with {l.number}{l.seconds ? `, ${l.seconds} s` : ""}: {l.reason}.</p>
      {l.expected !== undefined && <p className="fp-hint">Voice heard: {l.received} of {l.expected} packets, {l.lossPercent} % lost. Delay {l.delayMs === null ? "unknown" : `${l.delayMs} ms`}, jitter {l.jitterMs === null ? "unknown" : `${l.jitterMs} ms`}.{l.silentSeconds ? ` Nothing was heard for the last ${l.silentSeconds} s.` : ""}</p>}
    </div>}
  </div>;
}
