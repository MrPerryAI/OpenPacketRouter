import {renderInstructions} from "../guide.js";
import {useEffect, useMemo, useRef} from "react";
// The student guide (rendered by guide.js) and the lab's Linux comparisons.
import {useStore, runInConsole} from "../store.js";

export function Badge() {
  const S = useStore(), v = S.badge;
  return <section id="badge" className="badge" hidden={!v.length}>
    {v.length > 0 && <>
      <details key={S.labValue}>
        <summary>How the simulator was tested</summary>
        <p>Behaviour checked against real Linux: {v.map(x => x.feature).join(", ")}</p>
        <ul>{v.map(x => <li key={x.feature}>{x.description}</li>)}</ul>
      </details>
    </>}
  </section>;
}

export function Guide() {
  const S = useStore();
  const text = !S.labValue && typeof S.spec?.instructions === "string" ? S.spec.instructions : "";
  const html = useMemo(() => text ? renderInstructions(text, S.spec.nodes) : S.guide, [text, S.spec, S.guide]);
  const label = text ? "Instructions" : "Student guide", box = useRef(null);
  useEffect(() => {   // a guide closed on screen still prints
    let closed = false;
    const open = () => { closed = !box.current.open; box.current.open = true; }, restore = () => { if (closed) box.current.open = false; };
    addEventListener("beforeprint", open); addEventListener("afterprint", restore);
    return () => { removeEventListener("beforeprint", open); removeEventListener("afterprint", restore); };
  }, []);
  return <section id="guideBox" hidden={html === null}>
    <details id="guide" ref={box} open><summary>{label}</summary>
      <div id="guideBody" className="guide" tabIndex={0} role="region" aria-label={label} dangerouslySetInnerHTML={{__html: html || ""}}
        onClick={e => { const b = e.target.closest && e.target.closest(".run-cmd"); if (b) runInConsole(b.dataset.device, b.dataset.cmd); }} />
    </details>
  </section>;
}
