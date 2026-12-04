// Cabling UI: the cable palette, the port picker (a popover at the device), the serial DCE question, and the cable info card.
import {useEffect, useLayoutEffect, useRef, useState} from "react";
import {useStore, chooseCable, pickPort, closePicker, confirmSerial, toggleCut, setCableDelay, changeCable, deleteLink, deleteConsole, clearCable} from "../store.js";
import {CABLES, cableInfo, portChoices, linkView, linkState, cableName, linkMedia, kindWord, splitRef} from "../cables.js";

const icons = import.meta.glob("../assets/icons/cable-*.svg", {eager: true, import: "default"});
export const cableIcon = id => icons[`../assets/icons/cable-${id}.svg`];

/** The Cables group of the toolbar: choosing a type enters cable mode (the cursor changes; Esc leaves it). */
export function CablePalette() {
  const S = useStore(), on = S.tool === "cable";
  return <div className="tool-group cable-palette" role="group" aria-label="Cables">
    <span className="tl">Cables</span>
    {CABLES.map(c => <button key={c.id} type="button" data-cable={c.id} className={`cable-btn${on && S.cableType === c.id ? " on" : ""}`} aria-pressed={on && S.cableType === c.id}
      title={`${c.label}: ${c.hint}`} onClick={() => chooseCable(c.id)}>
      <img src={cableIcon(c.id)} alt="" width={36} height={24} /><span>{c.short || c.label}</span></button>)}
  </div>;
}

/** Where a floating card goes: next to the device box `a` (viewport coordinates), flipped and clamped to stay on screen. */
function place(a, w, h) {
  const pad = 8, vw = innerWidth, vh = innerHeight;
  let left = a.x + a.w + 10; if (left + w > vw - pad) left = a.x - w - 10;
  left = Math.max(pad, Math.min(vw - w - pad, left));
  const top = Math.max(pad, Math.min(vh - h - pad, a.y + a.h / 2 - 30));
  return {left, top};
}

/** Click outside closes. Registered a tick late, so the click that opened it does not close it. */
function useOutside(ref, close) {
  useEffect(() => {
    const on = e => { if (ref.current && !ref.current.contains(e.target) && !(e.target.closest && e.target.closest(".node"))) close(); };
    const t = setTimeout(() => document.addEventListener("pointerdown", on), 0);
    return () => { clearTimeout(t); document.removeEventListener("pointerdown", on); };
  }, [ref, close]);
}

/** The port picker: every port of the clicked device, what the used ones connect to, and why a port can't take this cable. */
export function PortPicker() {
  const S = useStore(), pk = S.picker, ref = useRef(null), [pos, setPos] = useState(null), [tip, setTip] = useState("");
  useOutside(ref, closePicker);
  useLayoutEffect(() => { if (pk && ref.current) setPos(place(pk.anchor, ref.current.offsetWidth, ref.current.offsetHeight)); }, [pk && pk.node, pk && pk.end, S.spec]);
  const opener = useRef(null), isOpen = !!pk;
  useEffect(() => {   // focus goes back to where it was when the picker closes (Escape, a pick, or a click outside leaves focus on the page body)
    if (!isOpen) return;
    opener.current = document.activeElement;
    return () => { const back = opener.current; opener.current = null; if (document.activeElement === document.body && back?.isConnected) back.focus({preventScroll: true}); };
  }, [isOpen]);
  useEffect(() => { setTip(""); if (pk && ref.current) { const b = ref.current.querySelector('[role=menuitem]:not([aria-disabled=true])'); if (b) b.focus({preventScroll: true}); } }, [pk && pk.node, pk && pk.end]);
  if (!pk || !S.spec || !S.spec.nodes.some(n => n.name === pk.node)) return null;
  const n = S.spec.nodes.find(x => x.name === pk.node), cable = cableInfo(S.cableType), {rows, add, note} = portChoices(S.spec, pk.node, S.cableType);
  const key = e => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault(); const items = [...ref.current.querySelectorAll("[role=menuitem]")], i = items.indexOf(document.activeElement);
    items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
  };
  const row = (r, extra) => <li key={r.name} role="none"><button type="button" role="menuitem" data-port={r.name} data-peer={r.peer || undefined} aria-disabled={r.disabled || undefined}
    className={`pp-row${r.disabled ? " off" : ""}${r.peer ? " used" : ""}`} title={r.reason || `Plug the cable into ${r.name}`}
    onClick={() => !r.disabled && pickPort(r.name)} onMouseEnter={() => setTip(r.reason)} onFocus={() => setTip(r.reason)} onMouseLeave={() => setTip("")}>
    <i className={`pp-light ${r.peer ? "used" : "free"}`} aria-hidden="true" />
    <b title={r.name}>{r.short || r.name}</b><em className={`pp-media ${r.media}`}>{r.media}</em>
    <span className="pp-peer">{r.peer ? `→ ${r.peer}` : r.disabled ? "" : "free"}</span>{extra}</button></li>;
  return <div ref={ref} className="portpick" role="menu" aria-label={`Ports of ${pk.node}`} style={pos ? {left: pos.left, top: pos.top} : {left: -9999, top: 0}} onKeyDown={key}>
    <header><img src={cableIcon(cable.id)} alt="" width={30} height={20} /><div><b>{pk.node}</b><small>{kindWord(n.kind)} · {cable.label} · end {pk.end} of 2</small></div></header>
    <ul>
      {rows.map(r => row(r))}
    </ul>
    {add && <div className="pp-addwrap"><button type="button" role="menuitem" className="pp-row add" data-add-port={add.name} title={n.kind === "switch" ? "Switch ports are created when you cable them" : `Make a new ${add.media} interface`}
        onClick={() => pickPort(add.name)} onMouseEnter={() => setTip("")}><i className="pp-plus" aria-hidden="true">+</i><b>Add {add.media === "copper" ? "" : add.media + " "}{n.kind === "switch" ? "port" : "interface"}</b><span className="pp-peer">{add.name}</span></button></div>}
    <footer>{tip || note || "Grey ports are in use or do not fit this cable."}</footer>
  </div>;
}

/** Serial cables: pick the DCE end and optionally configure its clock rate. */
export function SerialDialog() {
  const S = useStore(), q = S.serialAsk, ref = useRef(null), [pos, setPos] = useState(null), [dce, setDce] = useState("a"), [clock, setClock] = useState("");
  useOutside(ref, closePicker);
  useLayoutEffect(() => { if (q && ref.current) setPos(place(q.anchor, ref.current.offsetWidth, ref.current.offsetHeight)); }, [q]);
  useEffect(() => { setDce("a"); setClock(""); }, [q]);
  if (!q) return null;
  const end = d => d === "a" ? q.a : q.b, node = n => S.spec.nodes.find(x => x.name === n), d = end(dce), has = (node(d.node).clockRate || {})[d.port];
  const submit = e => { e.preventDefault(); confirmSerial(dce, clock); };
  return <form ref={ref} className="portpick serial-ask" role="dialog" aria-label="Serial cable: choose the DCE end" style={pos ? {left: pos.left, top: pos.top} : {left: -9999, top: 0}} onSubmit={submit}>
    <header><img src={cableIcon("serial")} alt="" width={30} height={20} /><div><b>Serial cable</b><small>Which end is the DCE (the end that sets the clock)?</small></div></header>
    <div className="sa-body">
      {["a", "b"].map(k => <label key={k} className="sa-opt"><input type="radio" name="dce" value={k} checked={dce === k} onChange={() => setDce(k)} />
        <span><b>{end(k).node}:{end(k).port}</b>{k === "a" ? " (first end)" : ""}</span></label>)}
      {has ? <p className="sa-note">{d.node}:{d.port} already has a clock rate of {has} bit/s.</p>
        : <><label className="sa-clock">Optional clock rate for {d.node}:{d.port} (bit/s)<input name="clock" inputMode="numeric" value={clock} onChange={e => setClock(e.target.value)} aria-label="Clock rate in bits per second" /></label>
          <p className="sa-note">Teaching model: the serial link stays down until the DCE end has a clock rate.</p></>}
      <p className="sa-note">Configure addresses on the devices after cabling.</p>
    </div>
    <div className="sa-actions"><button type="submit" className="on" data-act="connect">Connect</button><button type="button" onClick={closePicker}>Cancel</button></div>
  </form>;
}

/** The info card for the selected cable: ends, type, delay, state (and why if it is down), and the explicit actions. */
export function CableCard({tf, wrap}) {
  const S = useStore(), sel = S.selCable, ref = useRef(null), [pos, setPos] = useState({left: 12, top: 12}), [menu, setMenu] = useState(false);
  useEffect(() => setMenu(false), [sel && sel.i, sel && sel.kind]);
  useLayoutEffect(() => {   // sits next to the middle of the cable, inside the map
    if (!sel || !wrap.current || !ref.current) return;
    const el = wrap.current.querySelector(`.cable-group[data-${sel.kind === "console" ? "console" : "link"}="${sel.i}"] .cable-hit`), w = wrap.current.getBoundingClientRect();
    if (!el) return;
    const r = el.getBoundingClientRect(), cw = ref.current.offsetWidth, ch = ref.current.offsetHeight;
    let left = r.left + r.width / 2 - w.left + 18, top = r.top + r.height / 2 - w.top - ch / 2;
    if (left + cw > w.width - 8) left = r.left + r.width / 2 - w.left - cw - 18;
    setPos({left: Math.max(8, Math.min(w.width - cw - 8, left)), top: Math.max(8, Math.min(w.height - ch - 8, top))});
  }, [sel, S.pos, S.spec, S.cut, tf, menu]);
  if (!sel || !S.spec) return null;
  if (sel.kind === "console") {
    const c = (S.spec.consoles || [])[sel.i]; if (!c) return null;
    return <aside ref={ref} className="cable-card" role="dialog" aria-label={`Console cable ${c[0]} to ${c[1]}`} style={pos}>
      <header><img src={cableIcon("console")} alt="" width={34} height={22} /><div><b>{c[0]} – {c[1]}</b><small>Console cable</small></div><button className="cc-x" aria-label="Close" onClick={clearCable}>×</button></header>
      <dl><dt>Carries</dt><dd>No packets: it only opens {c[1]}'s command line from {c[0]}</dd><dt>State</dt><dd className="ok">Connected</dd></dl>
      <div className="cc-actions"><button className="del" data-act="delete" onClick={() => deleteConsole(sel.i)}>Delete</button></div>
    </aside>;
  }
  const l = S.spec.links[sel.i]; if (!l) return null;
  const v = linkView(S, sel.i), st = linkState(v), shape = v.shape && v.shape.shape, lossy = v.shape && (v.shape.loss || v.shape.lossBack);
  const types = CABLES.filter(c => c.id !== "console"), cur = v.cable;
  const fits = id => { // would this cable fit both ends?
    if (id === "auto") return "";
    const A = S.spec.nodes.find(n => n.name === v.a.node), B = S.spec.nodes.find(n => n.name === v.b.node);
    if (id === "serial" && (A.kind !== "router" || B.kind !== "router")) return "Serial cables connect routers";
    const want = cableInfo(id).media, m = n => (n.media && n.media[n.port]) || "copper";
    for (const [n, e] of [[A, v.a], [B, v.b]]) if (want !== m({...n, port: e.port})) return `${e.node}:${e.port} is a ${m({...n, port: e.port})} port; ${cableInfo(id).label.toLowerCase()} needs ${want}`;
    return "";
  };
  return <aside ref={ref} className={`cable-card ${st.state}`} role="dialog" aria-label={`Cable ${l[0]} to ${l[1]}`} style={pos} data-state={st.state}>
    <header><img src={cableIcon(cur)} alt="" width={34} height={22} /><div><b>{l[0]} – {l[1]}</b><small>{cableName(v)}</small></div><button className="cc-x" aria-label="Close" onClick={clearCable}>×</button></header>
    <dl>
      <dt>Ends</dt><dd>{splitRef(l[0]).node} <code>{v.a.port}</code> ↔ {v.b.node} <code>{v.b.port}</code></dd>
      <dt>Cable</dt><dd>{cableName(v)}, {linkMedia(v)}{v.dce ? <>. DCE end: <code>{v.dce}</code></> : null}</dd>
      <dt>Delay</dt><dd><form className="cc-delay" key={`${sel.i}:${v.delay}`} onSubmit={e => { e.preventDefault(); setCableDelay(sel.i, e.currentTarget.elements.delay.value); }}>
        <input name="delay" type="number" min="0" max="100000" step="any" defaultValue={v.delay} aria-label="Cable delay in milliseconds" /> ms <button data-delay="set">Set</button></form>
        {shape ? `Shaped to ${shape.rate}` : ""}{shape && lossy ? ", " : ""}{lossy ? "lossy" : ""}</dd>
      <dt>State</dt><dd className={st.up ? "ok" : st.admin ? "warn" : "bad"}>{st.up ? "Up" : st.admin ? "Shut down (admin down)" : st.state === "cut" ? "Unplugged" : "Down"}{!st.up && <span className="why">{st.reason}</span>}</dd>
    </dl>
    <div className="cc-actions">
      <button data-act="unplug" onClick={() => toggleCut(sel.i)} title={st.admin && v.shut ? "Undo the shutdown on this cable and run everything again" : S.cut.has(sel.i) ? "Plug the cable back in and run everything again" : "Unplug the cable (a physical fault, not a shutdown) and run everything again"}>{st.admin && v.shut ? "Bring up" : S.cut.has(sel.i) ? "Replug" : "Unplug"}</button>
      <button data-act="change" aria-expanded={menu} onClick={() => setMenu(m => !m)}>Change cable type</button>
      <button className="del" data-act="delete" onClick={() => deleteLink(sel.i)}>Delete</button>
    </div>
    {menu && <div className="cc-types" role="group" aria-label="Cable type">{types.map(c => { const why = fits(c.id);
      return <button key={c.id} data-type={c.id} className={c.id === cur ? "on" : ""} aria-disabled={why ? true : undefined} title={why || (c.id === cur ? "This cable is already this type" : c.hint)}
        onClick={() => { if (why || c.id === cur) return; changeCable(sel.i, c.id); setMenu(false); }}><img src={cableIcon(c.id)} alt="" width={30} height={20} />{c.short || c.label}</button>; })}</div>}
  </aside>;
}
