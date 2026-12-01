import {useEffect, useState} from "react";
import {useStore, select, clearSelection, moveNode, saveLayout, toggleCut, deleteLink, toolClick, openConsole, portState, playbackInterval} from "../store.js";
import {vlanColor} from "../constants.js";
import DeviceIcon, {iconHalf} from "./DeviceIcon.jsx";
import PacketToken from "./PacketToken.jsx";

function linkInfo(spec, l, idx) {
  const [a, b] = [l[0], l[1]].map(r => { const [node, iface] = r.split(":"); return {node, iface}; });
  const vl = end => { const n = spec.nodes.find(x => x.name === end.node); if (!n || n.kind !== "switch" || !n.vlans) return null;
    const c = n.vlans[end.iface] || {access: 1}; return c.access !== undefined ? {access: c.access} : {trunk: c.trunk, native: c.native}; };
  const va = vl(a), vb = vl(b), trunk = (va && va.trunk) || (vb && vb.trunk);
  const access = !trunk && ((va && va.access) || (vb && vb.access));
  return {idx, a, b, trunk, access, delay: l[2] ?? 1, shape: l[3]};
}

function Cable({S, l, i}) {
  const info = linkInfo(S.spec, l, i), p = S.pos[info.a.node], q = S.pos[info.b.node];
  if (!p || !q) return null;
  const cut = S.cut.has(i), st = S.sim.steps[S.step], active = !!st && st.link === i;
  const cls = ["cable"]; if (info.trunk) cls.push("trunk"); if (cut) cls.push("cut"); if (info.shape && (info.shape.loss || info.shape.lossBack)) cls.push("lossy"); if (active) cls.push("active");
  const lossy = info.shape && (info.shape.loss || info.shape.lossBack);
  const style = cut ? undefined : info.access ? {stroke: vlanColor(info.access)} : info.trunk ? {stroke: "var(--opr-trunk)"} : undefined;
  const title = `${l[0]} — ${l[1]}, ${info.delay} ms` + (info.trunk ? `, trunk VLANs ${info.trunk.join(", ")}` : info.access ? `, VLAN ${info.access}` : "") +
    (info.shape ? `, shaped ${info.shape.shape?.rate ?? ""}` : "") + (lossy ? ", lossy (frames can be dropped)" : "") + (cut ? " (unplugged: click to plug back in)" : " (click to unplug)");
  const onClick = () => S.tool === "delete" ? deleteLink(i) : S.tool === "select" ? toggleCut(i) : undefined;
  const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
  return <g className="cable-group" data-link={i}>
    <line className={cls.join(" ")} x1={p.x} y1={p.y} x2={q.x} y2={q.y} data-link={i} style={style} />
    {/* wide, invisible, on top: easy to click */}
    <line className="cable-hit" x1={p.x} y1={p.y} x2={q.x} y2={q.y} tabIndex={0} role="button"
      aria-label={`Cable ${l[0]} to ${l[1]}, ${cut ? "unplugged. Enter plugs it back in" : "plugged in. Enter unplugs it"}`}
      onClick={onClick} onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); toggleCut(i); } }} />
    <title>{title}</title>
    {cut ? <text className="cutmark" x={mx} y={my + 5} textAnchor="middle">✂</text>
      : (info.trunk || info.access > 1) ? <text className="vlan-label" x={mx + 6} y={my - 6}>{info.trunk ? `trunk ${info.trunk.join(",")}` : `VLAN ${info.access}`}</text> : null}
  </g>;
}

/** Port label and (on a switch) the spanning-tree state dot, near one end of a cable. */
function PortEnd({S, end, from, to}) {
  const d = Math.hypot(to.x - from.x, to.y - from.y) || 1, ux = (to.x - from.x) / d, uy = (to.y - from.y) / d;
  const n = S.spec.nodes.find(z => z.name === end.node);
  const [hw, hh] = iconHalf(n ? n.kind : "host"), edge = Math.min(hw / (Math.abs(ux) || 1e-9), hh / (Math.abs(uy) || 1e-9)) + 8;
  const x = from.x + ux * edge, y = from.y + uy * edge, lx = from.x + ux * (edge + 16), ly = from.y + uy * (edge + 16);
  const st = n && n.kind === "switch" ? portState(S, end.node, end.iface) : null;
  return <>
    <text className="port" x={lx - uy * 9} y={ly + ux * 9 + 3} textAnchor="middle">{end.iface}</text>
    {st && <circle className={`port-dot ${st}`} cx={x} cy={y} r={5} data-port={`${end.node}:${end.iface}`}><title>{`${end.node} ${end.iface}: ${st}`}</title></circle>}
  </>;
}

/** Keyboard on a focused device: Enter/Space select, C opens its console, arrows move it (Shift: bigger steps), Escape clears the selection. */
function nodeKey(e, S, name) {
  const step = e.shiftKey ? 40 : 10, d = {ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step]}[e.key];
  if (d) { e.preventDefault(); e.stopPropagation(); const p = S.pos[name];
    moveNode(name, {x: Math.max(30, Math.min(870, p.x + d[0])), y: Math.max(30, Math.min(530, p.y + d[1]))}); }
  else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); select(name); }
  else if (e.key === "c" || e.key === "C") { e.preventDefault(); openConsole(name); }
  else if (e.key === "Escape") clearSelection();
}

function startDrag(e, name) {
  const svg = e.currentTarget.ownerSVGElement, pt = svg.createSVGPoint(), start = {x: e.clientX, y: e.clientY}; let moved = false;
  const toSvg = ev => { pt.x = ev.clientX; pt.y = ev.clientY; return pt.matrixTransform(svg.getScreenCTM().inverse()); };
  const move = ev => { if (Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > 4) moved = true;
    if (!moved) return; const q = toSvg(ev); moveNode(name, {x: Math.round(q.x), y: Math.round(q.y)}, false); };
  const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up);
    if (moved) saveLayout(); else select(name); };
  window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
}

/** Device caption under the icon: its kind and first address. */
function caption(n) {
  const ip = n.ifaces ? Object.values(n.ifaces)[0] : null;
  return n.kind === "switch" ? (n.stp ? "switch · STP" : n.vlans ? "switch · VLANs" : "switch") : ip ? `${n.kind} · ${ip}` : n.kind;
}

function Device({S, n}) {
  const p = S.pos[n.name]; if (!p) return null;
  const st = S.sim.steps[S.step], busy = !!st && st.to === n.name;
  const cls = `node ${n.kind}${S.selected === n.name ? " selected" : ""}${S.pending === n.name ? " pending" : ""}${busy ? " busy" : ""}`;
  return <g className={cls} data-node={n.name} transform={`translate(${p.x},${p.y})`} tabIndex={0} role="button"
    aria-label={`${n.kind} ${n.name}${S.selected === n.name ? ", selected" : ""}. Enter selects, C opens the console, arrow keys move it.`}
    onPointerDown={e => S.tool === "select" ? startDrag(e, n.name) : toolClick(n.name)}
    onDoubleClick={() => openConsole(n.name)} onKeyDown={e => nodeKey(e, S, n.name)}>
    <DeviceIcon kind={n.kind} />
    <text className="name" y={n.kind === "router" ? 4 : 2}>{n.name}</text>
    <text className="sub" y={n.kind === "router" ? 38 : 32}>{caption(n)}</text>
  </g>;
}

const ease = f => f < .5 ? 2 * f * f : 1 - (-2 * f + 2) ** 2 / 2;
/** Progress 0..1 of the current frame along its cable: eases over most of the step interval (instant under reduce motion). */
function useProgress(key, dur) {
  const [cur, setCur] = useState({key, p: 0});
  useEffect(() => {
    if (!dur) { setCur({key, p: 1}); return; }
    let raf; const t0 = performance.now();
    const frame = now => { const f = Math.min(1, (now - t0) / dur); setCur({key, p: ease(f)}); if (f < 1) raf = requestAnimationFrame(frame); };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [key, dur]);
  return cur.key === key ? cur.p : 0;
}

function PacketLayer({S}) {
  const st = S.sim.steps[S.step];
  const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const progress = useProgress(st ? st.i : "", reduced ? 0 : Math.min(700, playbackInterval() * 0.85));
  const p = st && S.pos[st.from], q = st && S.pos[st.to];
  return <g className="packets">{p && q && <PacketToken kind={st.kind} from={p} to={q} progress={progress} />}</g>;
}

export default function NetMap() {
  const S = useStore();
  if (!S.spec || !S.sim) return <svg id="map" viewBox="0 0 900 560" />;
  return <svg id="map" viewBox="0 0 900 560" className={`tool-${S.tool}`} role="group" aria-label="Network map: Tab moves between devices and cables">
    <g className="links">{S.spec.links.map((l, i) => <Cable key={i} S={S} l={l} i={i} />)}</g>
    <g className="ports">{S.spec.links.map((l, i) => {
      const info = linkInfo(S.spec, l, i), p = S.pos[info.a.node], q = S.pos[info.b.node];
      return p && q ? <g key={i}><PortEnd S={S} end={info.a} from={p} to={q} /><PortEnd S={S} end={info.b} from={q} to={p} /></g> : null;
    })}</g>
    <g className="nodes">{S.spec.nodes.map(n => <Device key={n.name} S={S} n={n} />)}</g>
    <PacketLayer S={S} />
  </svg>;
}
