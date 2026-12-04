// The top bar: lab picker, open / save / share, autosave restore and the storm badge.
import {useEffect, useState} from "react";
import {useStore, newBlankProject, chooseLab, openSpecFile, openActionsFile, saveSpec, saveYaml, saveActions, shareLink, restoreAutosave} from "../store.js";

const label = {TREE: "No loop", CIRCULATING: "Loop: broadcasts circulate", AMPLIFYING: "Broadcast storm", DECAYING: "Loop, decaying"};
const ms = t => `${(t * 1000).toFixed(t < 0.01 ? 3 : 1)} ms`;

/** The engine's storm math on the network as cabled now: no loop, circulating, or a storm with its growth rate (a teaching model). */
function Storm({an}) {
  const s = an && an.storm;
  if (!s) return <div id="storm" className="storm" title="Storm math: what one broadcast would do on this network as cabled now (a teaching model)" />;
  const detail = s.regime === "AMPLIFYING" ? `ρ ${s.rho.toFixed(3)} · grows ×e every ${ms(1 / s.growthRate)} · doubles every ${ms(s.doublingTime)}`
    : s.regime === "TREE" ? "ρ 0: every broadcast dies out" : `ρ ${s.rho.toFixed(3)} · growth rate 0`;
  return <div id="storm" className={`storm ${s.regime}`} data-regime={s.regime} data-rho={s.rho} data-growth={s.growthRate}
    title="Storm math: what one broadcast would do on this network as cabled now (a teaching model)">{label[s.regime] || s.regime}<small>{detail}</small></div>;
}

function FileButton({id, children, onFile}) {
  return <label className="file" tabIndex={0} role="button" onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.querySelector("input").click(); } }}>
    {children} <input type="file" id={id} accept=".json,.yaml,.yml,application/json" onChange={e => { const f = e.target.files[0]; if (f) onFile(f); e.target.value = ""; }} />
  </label>;
}

/** True on phone widths, where the project buttons fold into one "Project" menu so the map starts near the top. */
function usePhone() {
  const [phone, setPhone] = useState(() => matchMedia("(max-width: 700px)").matches);
  useEffect(() => { const m = matchMedia("(max-width: 700px)"), on = () => setPhone(m.matches); m.addEventListener("change", on); return () => m.removeEventListener("change", on); }, []);
  return phone;
}

export default function Toolbar() {
  const S = useStore(), phone = usePhone();
  const files = <>
    <button id="newBlank" title="Start an empty project: no devices, no cables" onClick={newBlankProject}>New blank</button>
    <FileButton id="specFile" onFile={openSpecFile}>Open spec…</FileButton>
    <button id="saveSpec" title="Download this network as spec JSON" onClick={saveSpec}>Save spec</button>
    <button id="saveYaml" title="Download this network as spec YAML" onClick={saveYaml}>Save YAML</button>
    <button id="saveActions" title="Download the actions as JSON" onClick={saveActions}>Save actions</button>
    <button id="share" title="Copy a link that opens this network and its actions (no server involved)" onClick={shareLink}>Share link</button> 
    <button id="restore" title="Reload the network autosaved in this browser" hidden={!S.hasAutosave} onClick={restoreAutosave}>Restore autosave</button>
    <FileButton id="actionsFile" onFile={openActionsFile}>Open actions…</FileButton>
  </>;
  return <header className="bar">
    <h1>OpenPacketRouter <span>Studio</span></h1>
    <label>Lab <select id="examples" aria-label="Example lab" value={S.labValue} onChange={e => e.target.value !== "" && chooseLab(e.target.value)}>
      {S.examples.map((e, i) => <option key={e.id} value={String(i)}>{e.title}</option>)}
      <option value="" disabled hidden>(your file)</option>
    </select></label>
    {phone ? <details className="project-menu"><summary>Project</summary><div className="project-files">{files}</div></details> : files}
    <span id="shareMsg" role="status">{S.shareMsg}</span>
    <Storm an={S.an} />
  </header>;
}
