import {useState} from "react";
import {addLink} from "../editor.js";
import {kindWord, linkState, linkView, portChoices} from "../cables.js";
import {portsOf} from "../ports.js";
import {edit, getState, select, setTool, useStore} from "../store.js";

const cableByMedia = {copper: "auto", fiber: "fiber", serial: "serial"};
const portValue = port => `${port.media}:${port.name}`;

function availablePorts(spec, name, media) {
  if (!name) return [];
  return (media ? [media] : Object.keys(cableByMedia)).flatMap(m => {
    const {rows, add} = portChoices(spec, name, cableByMedia[m]);
    const free = rows.filter(port => !port.disabled);
    if (add) free.push({...add, newPort: true});
    return free;
  });
}

function Endpoint({end, nodes, device, onDevice, ports, port, onPort}) {
  return <fieldset>
    <legend>End {end}</legend>
    <label>Device {end}
      <select required value={device} onChange={e => onDevice(e.target.value)}>
        <option value="">Choose a device</option>
        {nodes.map(n => <option key={n.name} value={n.name}>{n.name}</option>)}
      </select>
    </label>
    <label>Port {end}
      <select required disabled={!device} value={port} onChange={e => onPort(e.target.value)}>
        <option value="">{device && !ports.length ? "No compatible free ports" : "Choose a port"}</option>
        {ports.map(p => <option key={portValue(p)} value={portValue(p)}>{p.newPort ? "Add " : ""}{p.name} ({p.media})</option>)}
      </select>
    </label>
  </fieldset>;
}

function ConnectForm({spec}) {
  const [deviceA, setDeviceA] = useState(""), [deviceB, setDeviceB] = useState("");
  const [portA, setPortA] = useState(""), [portB, setPortB] = useState("");
  const [dce, setDce] = useState("a"), [message, setMessage] = useState("");
  const a = spec.nodes.some(n => n.name === deviceA) ? deviceA : "";
  const b = deviceB !== a && spec.nodes.some(n => n.name === deviceB) ? deviceB : "";
  const portsA = availablePorts(spec, a);
  const pa = portsA.find(p => portValue(p) === portA);
  const portsB = availablePorts(spec, b, pa?.media);
  const pb = portsB.find(p => portValue(p) === portB);
  const ready = Boolean(pa && pb);

  const submit = event => {
    event.preventDefault();
    if (!ready) return;
    const opts = {cable: cableByMedia[pa.media]};
    if (opts.cable === "serial") opts.dce = dce === "a" ? `${a}:${pa.name}` : `${b}:${pb.name}`;
    try {
      if (!edit(addLink(getState().spec, a, b, pa.name, pb.name, opts), getState().actions, true)) {
        setMessage(getState().errors.join(" "));
        return;
      }
      setTool("select");
      setPortA("");
      setPortB("");
      setMessage(`Connected ${a}:${pa.name} to ${b}:${pb.name}.`);
    } catch (error) {
      setMessage(error.message);
    }
  };

  return <form aria-labelledby="connect-ports" onSubmit={submit}>
    <h3 id="connect-ports">Connect ports</h3>
    <p>Choose two devices and a free port on each. Both ports need the same media.</p>
    <div className="topology-endpoints">
      <Endpoint end="A" nodes={spec.nodes} device={a} onDevice={name => {
        setDeviceA(name);
        setPortA("");
        setPortB("");
        setMessage("");
        if (name === b) setDeviceB("");
      }} ports={portsA} port={pa ? portA : ""} onPort={value => {
        setPortA(value);
        setPortB("");
        setDce("a");
        setMessage("");
      }} />
      <Endpoint end="B" nodes={spec.nodes.filter(n => n.name !== a)} device={b} onDevice={name => {
        setDeviceB(name);
        setPortB("");
        setMessage("");
      }} ports={portsB} port={pb ? portB : ""} onPort={value => {
        setPortB(value);
        setMessage("");
      }} />
    </div>
    {pa?.media === "serial" && <label className="topology-dce">Serial DCE end (sets the clock)
      <select value={dce} onChange={e => setDce(e.target.value)}>
        <option value="a">End A</option>
        <option value="b">End B</option>
      </select>
    </label>}
    <button type="submit" aria-disabled={!ready}>Connect</button>
    <p className="topology-status" role="status">{message}</p>
  </form>;
}

function DevicePorts({S, device}) {
  const ports = portsOf(device, S.spec);
  return <li>
    <div className="topology-device">
      <h4>{device.name} <span>({device.model || kindWord(device.kind)})</span></h4>
      <button type="button" aria-label={`Select ${device.name}`} aria-pressed={S.selected === device.name || S.also.includes(device.name)}
        className={S.selected === device.name || S.also.includes(device.name) ? "on" : ""} onClick={() => { setTool("select"); select(device.name); }}>Select</button>
    </div>
    {ports.length ? <ul aria-label={`Ports of ${device.name}`}>{ports.map(port => {
      const state = port.linkedTo ? linkState(linkView(S, port.linkIndex)) : null;
      return <li key={port.name}>
        <strong>{port.name}</strong> ({port.media}) · {state
          ? `Cable to ${port.linkedTo} (${state.up ? "up" : state.admin ? "shut down" : state.state === "cut" ? "unplugged" : "down"})`
          : "No cable"}
      </li>;
    })}</ul> : <p>No ports yet.</p>}
  </li>;
}

export default function Topology() {
  const S = useStore(), [open, setOpen] = useState(false);
  if (!S.spec) return null;
  return <details className="topology" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>Topology devices and ports</summary>
    {open && <div className="topology-content">
      {S.spec.nodes.length >= 2
        ? <ConnectForm key={`${S.name}|${S.labValue}`} spec={S.spec} />
        : <p>Add two devices to connect their ports here.</p>}
      <h3>Devices</h3>
      {S.spec.nodes.length
        ? <ul className="topology-devices" aria-label="Topology devices">{S.spec.nodes.map(device => <DevicePorts key={device.name} S={S} device={device} />)}</ul>
        : <p>No devices yet.</p>}
      {!!S.spec.consoles?.length && <>
        <h3>Console links</h3>
        <ul aria-label="Console links">{S.spec.consoles.map(([a, b]) => <li key={a}>{a} to {b}</li>)}</ul>
      </>}
    </div>}
  </details>;
}
