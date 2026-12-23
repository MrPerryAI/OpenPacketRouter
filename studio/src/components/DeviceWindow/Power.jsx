// Power over Ethernet in the device window: where a phone or access point gets its power, and the setting of one port of a PoE switch.
import {useState} from "react";
import {useStore, currentState, configureDevice, switchPower} from "../../store.js";
import {shortName} from "../../../../engine/src/models.js";
import {POWERED} from "../../../../engine/src/poe.js";
import {Why} from "./Config.jsx";

/** The device's own power switch. */
export function PowerSwitch({n}) {
  return <div className="power-switch">
    {n.powerOff && <p role="status">{n.name} is turned off.</p>}
    {n.bootMonitor && <p role="status">{n.name} stopped while starting and waits at its console.</p>}
    <button type="button" onClick={() => switchPower(n.name)}>Turn power {n.powerOff ? "on" : "off"}</button>
  </div>;
}

/** A phone or access point: what powers it, and its own power supply. */
export function PowerSupply({n}) {
  const S = useStore(), devices = currentState(S) || {}, [error, setError] = useState("");
  if (!POWERED[n.model]) return null;
  const own = n.powerAdapter !== false, dead = !!devices[n.name]?.unpowered;
  const from = Object.entries(devices).flatMap(([sw, d]) => (d.poe?.ports || []).filter(p => p.neighbor === n.name && p.status === "on").map(p => ({sw, p})))[0];
  const status = n.powerOff ? "Turned off." : own ? "On its own power supply." : from ? `On ${from.p.watts.toFixed(1)} W from ${from.sw} ${shortName(from.p.port)}.`
    : dead ? "No power. Cable it to a port that supplies power, or plug in its own supply." : "Waiting for power.";
  return <div className="fp-details power-supply" data-power={dead ? "off" : "on"}>
    <h3>Power</h3>
    <p role="status" className={dead ? "bad" : undefined}>{status}</p>
    <label className="dw-check"><input type="checkbox" checked={own} onChange={e => setError(configureDevice(n.name, [e.target.checked ? "power adapter" : "no power adapter"]).error)}/>Own power supply plugged in</label>
    {error && <pre role="alert">{error}</pre>}
  </div>;
}

/** One access port of a PoE switch: auto, static or never, and the most it may give. */
export function PortPower({n, port, run}) {
  const set = n.poe?.[port], [mode, setMode] = useState(set?.mode ?? "auto"), [max, setMax] = useState(set?.max ? String(set.max / 1000) : ""), [msg, setMsg] = useState("");
  const submit = e => {
    e.preventDefault(); setMsg("");
    const mw = Math.round(Number(max) * 1000);
    if (mode !== "never" && max.trim() && !(mw >= 4000 && mw <= 30000)) return setMsg("The most power is from 4 to 30 watts.");
    run(`interface ${port}`, `power inline ${mode}${mode !== "never" && max.trim() ? ` max ${mw}` : ""}`);
  };
  return <form className="dw-form port-power" onSubmit={submit}>
    <label>Power over Ethernet<select name="poe" value={mode} onChange={e => setMode(e.target.value)}>
      <option value="auto">Auto: power a device that asks</option><option value="static">Static: set power aside for this port</option><option value="never">Never: power off</option></select></label>
    {mode !== "never" && <label>Most power (W)<input name="watts" value={max} onChange={e => setMax(e.target.value)} placeholder="30" inputMode="decimal"/></label>}
    <button>Apply</button><Why>{msg}</Why></form>;
}
