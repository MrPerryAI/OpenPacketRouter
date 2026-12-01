// The student guide (lab README or docs/labs/<lab>.md, rendered by guide.js) and the "checked against real Linux" badge.
import {useStore, runInConsole} from "../store.js";

export function Badge() {
  const S = useStore(), v = S.badge;
  return <section id="badge" className="badge" hidden={!v.length}>
    {v.length > 0 && <><strong>Checked against real Linux</strong><ul>{v.map((x, i) => <li key={i}>{`${x.feature}: ${x.against}`}</li>)}</ul></>}
  </section>;
}

export function Guide() {
  const S = useStore();
  // renderGuide escapes all text and keeps only relative links, so its HTML is safe to insert
  return <section id="guideBox" hidden={S.guide === null}>
    <details id="guide" open><summary>Student guide</summary>
      <div id="guideBody" className="guide" dangerouslySetInnerHTML={{__html: S.guide || ""}}
        onClick={e => { const b = e.target.closest && e.target.closest(".run-cmd"); if (b) runInConsole(b.dataset.device, b.dataset.cmd); }} />
    </details>
  </section>;
}
