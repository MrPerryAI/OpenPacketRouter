// A modem has no console: its lights and its few line settings are here (engine/src/wan.js).
import {useState} from "react";
import {useStore, edit, liveNetwork, getState} from "../store.js";
import {modemStatus} from "../../../engine/src/wan.js";
import {modemProblems} from "../../../engine/src/wan-config.js";

const rate = bits => bits >= 1e6 ? `${+(bits / 1e6).toFixed(1)} Mb/s` : `${Math.round(bits / 1000)} kb/s`;
const LIGHT = {on: "on", off: "off", blinking: "blinking"};

export default function ModemPanel({n}) {
  useStore();
  const net = liveNetwork(), status = net?.node(n.name) ? modemStatus(net, n.name) : null, m = n.modem || {};
  const [down, setDown] = useState(m.down || ""), [up, setUp] = useState(m.up || ""), [delay, setDelay] = useState(m.delay === undefined ? "" : String(m.delay));
  const [telephone, setTelephone] = useState(!!m.telephone), [filter, setFilter] = useState(!!m.filter), [done, setDone] = useState(false);
  const [error, setError] = useState("");
  function apply(event) {
    event.preventDefault();
    const settings = {...(down.trim() ? {down: down.trim()} : {}), ...(up.trim() ? {up: up.trim()} : {}), ...(delay.trim() ? {delay: Number(delay)} : {}),
      ...(telephone ? {telephone, filter} : {})};
    const spec = structuredClone(getState().spec), node = spec.nodes.find(x => x.name === n.name);
    if (Object.keys(settings).length) node.modem = settings; else delete node.modem;
    const problem = node.modem ? modemProblems(node)[0] : null;
    setError(problem ? problem.message.replace(/^./, c => c.toUpperCase()) + "." : "");
    if (problem) return setDone(false);
    setDone(edit(spec, undefined, true));
  }
  return <div className="modem-panel">
    {status && <>
      <h4>Lights</h4>
      <ul className="modem-lights">{[["Power", status.power], ["Line", status.line], ["Ethernet", status.ethernet]].map(([label, state]) =>
        <li key={label}><i className={`led ${state === "off" ? "off" : state === "blinking" ? "amber blink" : "green"}`} />{label}: {LIGHT[state]}</li>)}</ul>
      {status.reason && <p className="bad">{status.reason}</p>}
      <p>{status.type.replace(/^./, c => c.toUpperCase())}. Up to {rate(status.down)} down and {rate(status.up)} up, {status.delay} ms delay.</p>
    </>}
    <form className="dw-form" onSubmit={apply} onChange={() => setDone(false)}>
      <label>Download speed<input value={down} onChange={e => setDown(e.target.value)} placeholder="usual for this line" autoComplete="off" /></label>
      <label>Upload speed<input value={up} onChange={e => setUp(e.target.value)} placeholder="usual for this line" autoComplete="off" /></label>
      <label>Delay in ms<input value={delay} onChange={e => setDelay(e.target.value)} inputMode="numeric" placeholder="usual for this line" /></label>
      {n.model === "DSL-MODEM" && <>
        <label className="check"><input type="checkbox" checked={telephone} onChange={e => setTelephone(e.target.checked)} />A telephone shares this line</label>
        {telephone && <label className="check"><input type="checkbox" checked={filter} onChange={e => setFilter(e.target.checked)} />The telephone has a filter</label>}
      </>}
      <button type="submit">Apply</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {done && <p role="status">Settings applied.</p>}
  </div>;
}
