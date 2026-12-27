import Firewall from "./Firewall.jsx";
import {useEffect, useLayoutEffect, useRef, useState} from "react";
import {edit, changeModule, moduleChange, useStore, portState, currentState, toggleCut, openDeviceWindow, closeDeviceWindow} from "../../store.js";
import {linkCable, cableInfo, linkFacts, mediaOf, speedFromModem} from "../../cables.js";
import {speedText} from "../../../../engine/src/cable.js";
import Config from "./Config.jsx";
import Services from "./Services.jsx";
import Desktop, {Terminal} from "./Desktop.jsx";
import {iconKind} from "../DeviceIcon.jsx";
import WlanController, {LapController} from "./WlanController.jsx";
import AccessPoint from "./AccessPoint.jsx";
import HomeRouterSetup from "./HomeRouterSetup.jsx";
import HomeRouterPanel from "./HomeRouterPanel.jsx";
import AccessPointPanel from "./AccessPointPanel.jsx";
import {isHomeRouter} from "../../homeRouter.js";
import FrontPanel from "./FrontPanel.jsx";
import Phone from "./Phone.jsx";
import IotDevice from "./IotDevice.jsx";
import {arrowKeys} from "../roving.js";
import {portsOf, unpoweredNames} from "../../ports.js";
import {PowerSupply, PowerSwitch} from "./Power.jsx";
import ModemPanel from "../ModemPanel.jsx";
import {moduleSlots, defaultModule, moduleName, MODELS, nodeModelPorts, isLayer2, isPlainBox} from "../../../../engine/src/models.js";
import {portVlan, vlanLabel} from "../../vlanview.js";
import {LINUX_BRIDGE} from "../../constants.js";
import {dottedMac} from "../../../../cli/src/telephony.js";

const icons = import.meta.glob("../../assets/icons/*.svg", {eager: true, import: "default"});
function DeviceImage({n, home}) {
  const kind = home ? "wrt" : iconKind(n);
  return <img alt="" data-icon={kind} src={icons[`../../assets/icons/${kind}.svg`]} />;
}
function portsFor(S, n) {
  const ports = new Map([...nodeModelPorts(n).map(p => p.name), ...Object.keys({...n.ifaces, ...n.vlans, ...n.media})].map(name => [name, {name, state: "down", media: mediaOf(n, name)}]));   // a hardware model's ports exist cabled or not
  S.spec.links.forEach((link, index) => link.slice(0, 2).forEach((end, side) => {
    if (!end.startsWith(n.name + ":")) return;
    const name = end.slice(n.name.length + 1), live = portState(S, n.name, name);
    const state = S.shut.has(index) ? "admin" : S.cut.has(index) ? "cut" : n.kind === "switch" && (n.blocked || []).includes(name) ? "admin" : live === "disabled" ? "down" : live === "forwarding" || live === "up" ? "up" : "blocked";
    ports.set(name, {name, peer: link[1-side], index, state, media: mediaOf(n, name), cable: linkCable(link)});
  }));
  for (const name of Object.keys(n.channels || {})) ports.delete(name);   // a port-channel is not a socket: it is listed under Port-channels
  return [...ports.values()];
}
/** A switch's port-channels: the settings set on the channel and what each member port is doing. */
function Bundles({S, n}) {
  const channels = Object.entries(n.channels || {});
  if (!channels.length) return null;
  const live = (currentState(S) || {})[n.name]?.channels || [];
  return <div className="fp-details dw-bundles">
    <h3>Port-channels</h3>
    <dl>{channels.map(([name, c]) => {
      const state = live.find(x => x.name === name);
      const member = port => { const m = state?.members.find(x => x.port === port); return `${port} ${!m ? "" : m.suspended ? "suspended" : !m.up ? "down" : m.aggregated ? "bundled" : m.hotStandby ? "hot standby" : "not bundled"}`.trim(); };
      return [<dt key={name}>{name}</dt>, <dd key={name+"-settings"}>
        {vlanLabel(n.vlans?.[name])}{n.shutdown?.includes(name) ? ", shut down" : ""}{n.descriptions?.[name] ? `, ${n.descriptions[name]}` : ""}
        <br />{c.ports.length ? c.ports.map(member).join(", ") : "no member ports"}
      </dd>];
    })}</dl>
  </div>;
}
const MEDIA_TEXT = {copper: "Copper", fiber: "Fiber", serial: "Serial", coax: "Coax", wireless: "Wireless",
  catv: "TV coax",
  phone: "Telephone",
  pon: "Fiber",
  cellular: "Cellular"};
const SPEED = (s, bits) => bits ? (bits >= 1e6 ? `${bits / 1e6} Mbit/s` : `${bits / 1000} kbit/s`) + " (clock rate)" : s ? (s >= 1000 ? `${s / 1000} Gbit/s` : `${s} Mbit/s`) : "-";
/** Details of the selected port of a hardware model: what `show interfaces status` would say, and what it is plugged into. */
/** A cable's type, connector, length and running speed, from the cable on link `index`. */
const factsOf = (S, index) => index === null || index === undefined ? null : linkFacts(S.spec, S.spec.links[index], S.an?.links?.[index]);
const factsLine = f => [f.type, `${f.connector} connector`, ...(f.length === null ? [] : [`${f.length} m`]), ...(f.speed === undefined ? [] : [f.speed === null ? "not linked" : speedText(f.speed * 1e6)])].join(", ");
function PortDetails({n, row, power, counters, facts}) {
  if (!row) return <p className="fp-hint">Select a port to see its details.</p>;
  const v = n.vlans?.[row.name];
  return <div className="fp-details" data-port={row.name}>
    <h3>{row.name} <small>{row.short}</small></h3>
    <dl>
      <dt>Status</dt><dd>{row.status}</dd>
      <dt>Plugged into</dt><dd>{row.linkedTo ? <code>{row.linkedTo}</code> : "nothing"}</dd>
      <dt>Cable</dt><dd>{row.linkedTo ? row.cable : "-"}</dd>
      {row.linkedTo && facts && <><dt>Cable run</dt><dd data-fact="run">{factsLine(facts)}</dd></>}
      <dt>Port type</dt><dd>{row.media}{row.role && n.kind !== "hub" ? `, ${row.role}` : ""}</dd>
      {row.channel && <><dt>Port-channel</dt><dd>part of {row.channel}</dd></>}
      {!speedFromModem(row.media) && <><dt>Speed</dt><dd>{SPEED(row.speed, row.bitrate)}</dd></>}
      {n.kind === "hub" && <><dt>Duplex</dt><dd>half</dd></>}
      {counters && <><dt>Duplex</dt><dd>{counters.duplex}</dd><dt>Collisions</dt><dd>{counters.collisions}</dd><dt>Late collisions</dt><dd>{counters.lateCollisions}</dd><dt>CRC errors</dt><dd>{counters.crc}</dd><dt>Runts</dt><dd>{counters.runts}</dd></>}{row.dce !== undefined && <><dt>Serial end</dt><dd>{row.dce ? "DCE: supplies the clock" : "DTE: follows the clock"}</dd></>}
      {n.kind === "switch" && <><dt>VLAN</dt><dd>{portVlan(v).trunk ? `Trunk, VLANs ${portVlan(v).allowedAll ? "all" : portVlan(v).list.join(", ")}${v.native ? `, native ${v.native}` : ""}` : portVlan(v).dynamic ? `${v.mode.replace("-", " ")}, access VLAN ${portVlan(v).access}` : `Access, VLAN ${portVlan(v).access}`}</dd></>}
      {power && <><dt>Power over Ethernet</dt><dd>{power.mode === "auto" ? "" : `${power.mode}: `}{power.status === "on" ? `on, ${power.watts.toFixed(1)} W to ${power.neighbor}` : power.status === "denied" ? <span className="bad">denied, {power.reason}</span> : "off"}</dd></>}
      {row.reason && <><dt>Why</dt><dd className={row.fault || row.status === "err-disabled" ? "bad" : ""}>{row.reason}</dd></>}
    </dl>
    {row.linkedTo && <button onClick={() => toggleCut(row.linkIndex)} title={row.cut ? "Plug the cable back in" : row.admin && n.kind !== "switch" ? "Undo the shutdown on this cable" : "Unplug the cable (a physical fault, separate from shutdown)"}>{row.cut ? "Replug cable" : row.admin && n.kind !== "switch" ? "Bring up (undo shutdown)" : "Unplug cable"}</button>}
  </div>;
}
/** An IP phone's own state (engine/src/phone.js, teaching model): address, voice VLAN, what it hears. Calls are in the Phone tab. */
function PhoneStatus({S, n}) {
  const p = (currentState(S) || {})[n.name]?.phone;
  return <div className="fp-details phone-status" data-phone>
    <h3>Phone</h3>
    <p className="fp-hint">The phone learns its voice VLAN and IP address and passes PC traffic through. Make calls in the Phone tab.</p>
    <dl>
      <dt>State:</dt><dd>{p?.state ?? "not running"}</dd>
      <dt>MAC address</dt><dd>{p?.mac ? <code>{dottedMac(p.mac)}</code> : "-"}</dd>
      <dt>IPv4 address</dt><dd>{p?.ip ? <code>{p.ip}/{p.prefix}</code> : "none yet"}</dd>
      <dt>Voice VLAN</dt><dd>{p ? (p.voiceVlan === null ? "none learned (untagged)" : `${p.voiceVlan}, learned from CDP (frames tagged)`) : "-"}</dd>
      <dt>Switch</dt><dd>{p?.switch ? `${p.switch}, port ${p.switchPort}` : "not heard (no CDP)"}</dd>
      <dt>Ports</dt><dd>{p ? `${p.uplink} to the switch, ${p.pcPort} to the PC (passes its traffic through untagged)` : "-"}</dd>
    </dl>
  </div>;
}

function ModuleSlots({S, n}) {
  const [refused, setRefused] = useState(null);
  function change(slot, card) {
    setRefused(null);
    try { changeModule(n.name, slot, card); }
    catch { setRefused({slot, card}); }
  }
  // The refusal is asked again when the project changes: it goes when its cause does.
  let error = "";
  if (refused) try { moduleChange(n.name, refused.slot, refused.card); setRefused(null); } catch (e) { error = e.message; }
  return <div>
    {moduleSlots(n.model).map(slot => <label key={slot} style={{display:"block"}}>Slot {slot}{" "}
      <select style={{maxWidth:"100%"}} value={n.modules?.[slot] ?? defaultModule(n.model, slot)} onChange={e => change(slot, e.target.value)}>
        <option value="empty">Empty</option>
        <option value="serial">2 serial ({moduleName(n.model, "serial")})</option>
        <option value="gigabit">1 Gigabit ({moduleName(n.model, "gigabit")})</option>
      </select>
    </label>)}
    {error && <p role="alert">{error}</p>}
  </div>;
}

function ModelPhysical({S, n}) {
  const m = MODELS[n.model];
  const d = (currentState(S) || {})[n.name], bad = new Map((d?.secure || []).filter(x => x.errdisabled).map(x => [x.port, "psecure-violation"]));
  for (const x of d?.errdisabled || []) if (x.cause === "storm-control") bad.set(x.port, x.cause);
  const rows = portsOf(n, S.spec, {cut: S.cut, shut: S.shut, portState: p => portState(S, n.name, p), errDisabled: bad, unpowered: unpoweredNames(currentState(S))});
  const [sel, setSel] = useState(() => (rows.find(r => r.linkedTo) || {}).name ?? null);   // opens on the first cabled port, so the details are never empty
  const row = rows.find(r => r.name === sel) ?? null;
  const up = rows.filter(r => r.status === "connected").length;
  return <>
    <div className="dw-device compact"><p className="dw-summary">{up} of {rows.length} port{rows.length === 1 ? "" : "s"} connected</p>{n.model !== "IP-PHONE" && !n.modules && <p>{m.about}</p>}</div>
    {moduleSlots(n.model).length > 0 && <ModuleSlots key={n.name} S={S} n={n}/>}
    <FrontPanel node={n} ports={rows} selected={sel} onSelect={name => setSel(sel === name ? null : name)} />
    <ul className="fp-legend" aria-label="Port lights"><li><i className="led green"/>connected</li>{!isPlainBox(n.kind) && <><li><i className="led amber"/>blocked (spanning tree)</li><li><i className="led red"/>err-disabled or wrong cable</li></>}{n.kind === "hub" && <li><i className="led red"/>wrong cable</li>}<li><i className="led off"/>notconnect (nothing plugged in, or unplugged)</li>{n.kind !== "hub" && <li><i className="led admin"/>disabled (shut down)</li>}</ul>
    <PowerSupply n={n}/>
    {n.kind === "modem" && <ModemPanel key={n.name} n={n}/>}
    {n.model === "IP-PHONE" && <PhoneStatus S={S} n={n}/>}
    <PortDetails n={n} row={row} power={d?.poe?.ports.find(p => p.port === row?.name)} counters={d?.counters?.[row?.name]} facts={factsOf(S, row?.linkIndex)}/>
    <Bundles S={S} n={n}/>
  </>;
}
function Physical({n, ports, S}) {
  if (MODELS[n.model]) return <ModelPhysical S={S} n={n}/>;
  const consoles = (S.spec.consoles || []).filter(c => c.includes(n.name));
  return <><div className="dw-device"><p className="dw-summary">{ports.filter(p => p.peer).length} connected · {ports.length} ports</p>{n.kind === "switch" && <p>{LINUX_BRIDGE.about}</p>}</div>
    <h3>Ports</h3><div className="dw-ports">{ports.map(p => {
      const vlan = n.vlans?.[p.name];
      return <button key={p.name} disabled={!p.peer} title={p.peer ? (p.state === "cut" ? "Replug the cable" : p.state === "admin" && n.kind !== "switch" ? "Undo the shutdown" : "Unplug the cable") : "No cable connected: there is nothing to unplug"} onClick={() => toggleCut(p.index)}>
        <strong>{p.name}</strong><span className={'dw-state '+p.state}>{{cut: "unplugged", admin: "shut down"}[p.state] || p.state}</span><code>{p.peer || "Unconnected"}</code>
        <small className="dw-media" data-media={p.media}>{MEDIA_TEXT[p.media]}{p.cable ? " · " + (p.cable === "auto" ? "Auto cable" : cableInfo(p.cable).label + " cable") : ""}</small>
        {p.peer && <small className="dw-run">{factsLine(factsOf(S, p.index))}</small>}
        {n.kind === "switch" && <small>{portVlan(vlan).trunk ? 'Trunk · '+(portVlan(vlan).allowedAll ? "all" : portVlan(vlan).list.join(", "))+(vlan.native ? ' · native '+vlan.native : '') : portVlan(vlan).dynamic ? vlanLabel(vlan) : 'Access · VLAN '+portVlan(vlan).access}</small>}</button>;
    })}{consoles.map(c => <div key={c.join()} className="dw-console-port" data-console={c.join(">")}><strong>console</strong><span className="dw-state up">up</span><code>{c[0] === n.name ? c[1] : c[0]}</code>
      <small className="dw-media" data-media="console">Console cable · {c[0] === n.name ? "to" : "from"} {c[0] === n.name ? c[1] : c[0]}</small></div>)}</div>{!ports.length && !consoles.length && <p>No ports configured.</p>}{n.kind === "switch" && <Bundles S={S} n={n}/>}</>;
}
// A new window starts centred-ish and steps down and right by its cascade slot (the store hands out the first free one), and is
// clamped so the whole window starts inside the viewport.
function startPos(slot, big) {
  const w = Math.min(big ? 900 : 720, innerWidth * .98), h = Math.min(big ? 640 : 520, innerHeight * .94), off = (slot % 8) * 28;
  return {left: Math.round(Math.max(4, Math.min(innerWidth - w - 4, (innerWidth - w) / 2 - 60 + off))), top: Math.round(Math.max(4, Math.min(innerHeight - h - 4, (innerHeight - h) * .3 + off)))};
}
function DeviceWindow({S, n, w, depth, front}) {
  const home = isHomeRouter(S.spec, n.name);
  const tabs = isPlainBox(n.kind) ? ["Physical"] : MODELS[n.model]?.iot ? ["Physical", "Device", "CLI"] : n.model === "IP-PHONE" ? ["Physical", "Phone", "Services", "CLI", "Desktop"] : n.model === "WLC" ? ["Physical", "Config", "Wireless", "CLI"] : n.model === "LAP" ? ["Physical", "Config", "Controller", "CLI"] : home ? ["Physical", "Setup", "CLI"] : n.model === "AP" || n.wlan ? ["Physical", "Wireless", "CLI"] : ["Physical", ...(n.kind === "host" ? [] : ["Config"]), ...(n.kind !== "switch" || (n.model && !isLayer2(n)) ? ["Services"] : []), "CLI", ...(n.kind === "switch" || n.kind === "router" ? [] : ["Desktop", ...(n.model === "IP-PHONE" ? [] : ["Firewall"])])];
  const [tab, setTab] = useState(tabs.includes(w.tab) ? w.tab : "Physical"), box = useRef(null), drag = useRef(null);
  const opener = useRef(null), closeButton = useRef(null);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (box.current.contains(active)) return;
    opener.current = active;
    closeButton.current.focus();
  }, [w.req]);
  useEffect(() => { if (w.req && tabs.includes(w.tab)) setTab(w.tab); }, [w.req]);   // eslint-disable-line react-hooks/exhaustive-deps
  const [start] = useState(() => startPos(w.slot || 0, !!MODELS[n.model]));
  const ports = portsFor(S, n);
  const close = () => {
    if (box.current.querySelector("[data-unsaved]") && !window.confirm(`The text editor on ${n.name} has text that is not saved. Close the window and lose it?`)) return;
    closeDeviceWindow(n.name);
    opener.current?.focus();
  };
  return <section ref={box} role="dialog" aria-label={n.name+' device window'} className={'dw-window'+(front?' active':'')+(MODELS[n.model]?' dw-model':'')} style={{...start,zIndex:20+depth}}
    onPointerDownCapture={() => openDeviceWindow(n.name)} onFocusCapture={() => openDeviceWindow(n.name)}
    onKeyDown={e => {
      if (e.defaultPrevented || e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      close();
    }}>
    <header className="dw-title" onPointerDown={e => {
      if (e.target.closest("button") || e.button !== 0) return;
      const r = box.current.getBoundingClientRect(); drag.current = [e.clientX-r.left,e.clientY-r.top]; e.currentTarget.setPointerCapture(e.pointerId);
    }} onLostPointerCapture={() => drag.current=null} onPointerMove={e => {
      if (!drag.current) return;
      const el=box.current;
      el.style.left=Math.max(0,Math.min(innerWidth-el.offsetWidth,e.clientX-drag.current[0]))+'px';
      el.style.top=Math.max(0,Math.min(innerHeight-48,e.clientY-drag.current[1]))+'px';
    }}><DeviceImage n={n} home={home}/><strong>{n.name}</strong><small className={n.kind === "hub" || n.kind === "switch" && !n.model ? "exact" : undefined}>{home ? "Home wireless router" : MODELS[n.model]?.title ?? (n.wlan ? "Access point" : n.kind === "switch" ? LINUX_BRIDGE.label : n.kind)}</small><button ref={closeButton} aria-label={'Close '+n.name} onClick={close}>×</button></header>
    <nav role="tablist" aria-label="Device tabs" onKeyDown={e => arrowKeys(e, '[role="tab"]')}>{tabs.map(t => <button role="tab" id={`device-${w.id}-${t}`} aria-controls={`device-${w.id}-panel`} aria-selected={tab===t} tabIndex={tab===t ? 0 : -1} key={t} onClick={() => setTab(t)}>{t}</button>)}</nav>
    <div className="dw-body" role="tabpanel" id={`device-${w.id}-panel`} aria-labelledby={`device-${w.id}-${tab}`}>
      {n.powerOff && !["Physical", "CLI"].includes(tab) && <p>{n.name} is turned off. Turn it on in the Physical tab.</p>}
      <div hidden={tab!=="Physical"}><PowerSwitch n={n}/>{home ? <HomeRouterPanel S={S} n={n}/> : ["AP", "LAP", "WLC"].includes(n.model) ? <AccessPointPanel S={S} n={n}/> : <Physical n={n} ports={ports} S={S}/>}</div>
      {tabs.includes("Config") && <div hidden={tab!=="Config" || n.powerOff}><Config n={n} ports={ports}/></div>}
      {tab==="Wireless" && !n.powerOff && (n.model === "WLC" ? <WlanController node={n}/> : <AccessPoint node={n}/>)}
      {tab==="Controller" && !n.powerOff && <LapController node={n}/>}
      {tab==="Setup" && !n.powerOff && <div><HomeRouterSetup node={n}/></div>}
      {tab==="Phone" && !n.powerOff && <Phone n={n}/>}
      {tab==="Device" && !n.powerOff && <IotDevice n={n}/>}
      {tab==="Services" && !n.powerOff && <div><Services n={n}/></div>}
      {tab==="Firewall" && !n.powerOff && <Firewall n={n}/>}
      {tab==="CLI" && <Terminal n={n} cli/>}
      {tabs.includes("Desktop") && <div hidden={tab!=="Desktop" || n.powerOff}><Desktop n={n} S={S}/></div>}
    </div></section>;
}
export default function DeviceWindows() {
  const S=useStore();
  return <div className="dw-stack">{[...S.deviceWindows].sort((a,b) => a.id-b.id).map(w => {
    const i=S.deviceWindows.indexOf(w);
    const n=S.spec.nodes.find(n => n.name===w.name);
    return n && <DeviceWindow key={w.id} S={S} n={n} w={w} depth={i} front={i===S.deviceWindows.length-1}/>;
  })}</div>;
}
