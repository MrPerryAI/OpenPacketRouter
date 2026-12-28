import {usePhone} from "../phone.js";
import {HistoryButtons} from "./Editor.jsx";
import {memo, useEffect, useLayoutEffect, useMemo, useRef, useState} from "react";
import {useMapStore, placeNote, placeDevice, select, selection, clearSelection, moveNode, saveLayout, toggleSelected, deleteLink, deleteConsole, toolClick, selectCable, openConsole, openDeviceDefault, liveNetwork, portState, currentState, playbackInterval, shown, setViewCorner} from "../store.js";
import Annotations, {AnnotationCard} from "./Notes.jsx";
import Walls, {WallCard} from "./Walls.jsx";
import {MAP_UNITS_PER_METRE, stationLabel} from "../wireless.js";
import {kindName, vlanColor} from "../constants.js";
import {homeRouterOfPart, isInternalLink} from "../homeRouter.js";
import DeviceIcon, {iconHalf} from "./DeviceIcon.jsx";
import PacketToken from "./PacketToken.jsx";
import {portLabels} from "../portLabels.js";
import Inspector from "./Inspector.jsx";
import {CableCard} from "./Cables.jsx";
import {linkCable, linkView, linkState, splitRef} from "../cables.js";
import {caption, furtherCaption, deviceLabel, compactStations, COMPACT_STATION, labelRoom, MAX_LABEL_SCALE} from "../layout.js";
import {portVlan} from "../vlanview.js";

const W = 900, H = 560;

function linkInfo(spec, l, idx) {
  const [a, b] = [l[0], l[1]].map(r => { const [node, iface] = r.split(":"); return {node, iface}; });
  const vl = end => { const n = spec.nodes.find(x => x.name === end.node); if (!n || n.kind !== "switch" || !n.vlans) return null;
    const v = portVlan(n.vlans[end.iface]); return v.trunk ? {trunk: v.allowedAll ? "all" : v.list, native: v.native} : {access: v.access}; };
  const va = vl(a), vb = vl(b), trunk = (va && va.trunk) || (vb && vb.trunk);
  const access = !trunk && ((va && va.access) || (vb && vb.access));
  return {idx, a, b, trunk, access, delay: l[2] ?? 1, shape: l[3]};
}

// ---------------------------------------------------------------- device caption and footprint

/** The footprint of a device: its icon and the label block under it. Used to find where a cable leaves it. */
function footprint(n) {
  const [hw, hh] = iconHalf(n), cap = caption(n), more = furtherCaption(n), lw = Math.max(deviceLabel(n).length * 7.2, cap.length * 5.8, more.length * 5.8) / 2 + 4;
  return {hw, hh, lw, labelH: (cap ? 34 : 18) + (more ? 15 : 0)};
}
/** Distance from the device center to where the ray (ux, uy) leaves its icon + label, plus a small margin. */
function exitDist(fp, ux, uy) {
  const inside = (x, y) => (Math.abs(x) <= fp.hw + 3 && Math.abs(y) <= fp.hh + 3) || (Math.abs(x) <= fp.lw && y >= fp.hh && y <= fp.hh + fp.labelH + 2);
  let r = 8; while (r < 140 && inside(ux * r, uy * r)) r += 1; return r + 2;
}

// ---------------------------------------------------------------- cable geometry (shared by cables, port ends and packets)

/** The parallel-cable fan-out slot for the k-th cable between the same two devices: 0, +1, -1, +2, -2… It depends only on the
 *  cable's place among its parallels, never on how many there are, so adding or removing another cable never moves this one. */
export const fanSlot = k => k === 0 ? 0 : k % 2 === 1 ? (k + 1) / 2 : -k / 2;
const FAN = 44;

/** Curve from device a to device b, bent sideways by `off` map units (0 = straight), with where it leaves each icon and point(t). */
function curve(info, A, B, off, fp) {
  const sign = info.a.node <= info.b.node ? 1 : -1, d = Math.hypot(B.x - A.x, B.y - A.y) || 1, nx = -(B.y - A.y) / d * sign, ny = (B.x - A.x) / d * sign;
  const C = {x: (A.x + B.x) / 2 + nx * off, y: (A.y + B.y) / 2 + ny * off};
  const u = (P, Q) => { const dd = Math.hypot(Q.x - P.x, Q.y - P.y) || 1; return {x: (Q.x - P.x) / dd, y: (Q.y - P.y) / dd}; };
  const uA = u(A, C), uB = u(B, C), exA = exitDist(fp(info.a.node), uA.x, uA.y), exB = exitDist(fp(info.b.node), uB.x, uB.y);
  const at = t => ({x: (1 - t) ** 2 * A.x + 2 * (1 - t) * t * C.x + t * t * B.x, y: (1 - t) ** 2 * A.y + 2 * (1 - t) * t * C.y + t * t * B.y});
  return {info, A, B, C, uA, uB, exA, exB, d, at, path: `M${A.x} ${A.y}Q${C.x} ${C.y} ${B.x} ${B.y}`, off, angle: Math.atan2(B.y - A.y, B.x - A.x) * 180 / Math.PI};
}

/** For each link: end points, a quadratic control point (parallel cables fan out by their index), where it leaves each icon, and point(t).
 *  The array also carries `.consoles`: the same for each console cable (a thin line, bent aside when a data cable joins the same two devices). */
function useGeometry(S, fixed) {
  const topology = useMemo(() => {
    if (!S.spec) return null;
    const byName = Object.fromEntries(S.spec.nodes.map(n => [n.name, n])), fps = {}, pairs = new Map();
    const fp = name => fps[name] ||= footprint(byName[homeRouterOfPart(S.spec, name) || name]), pairKey = (a, b) => [a, b].sort().join("|");
    S.spec.links.forEach((l, i) => { const [a, b] = [l[0], l[1]].map(r => r.split(":")[0]); const k = pairKey(a, b); pairs.set(k, [...(pairs.get(k) || []), i]); });
    return {byName, pairs, fp, pairKey};
  }, [S.spec]);
  return useMemo(() => {
    if (!topology) return [];
    const {byName, pairs, fp, pairKey} = topology, out = [];
    S.spec.links.forEach((l, i) => {
      const old = fixed?.geometry[i];
      if (old && old.A === S.pos[old.info.a.node] && old.B === S.pos[old.info.b.node]) { out.push(old); return; }
      const info = linkInfo(S.spec, l, i), A = S.pos[info.a.node], B = S.pos[info.b.node];
      if (!A || !B || !byName[info.a.node] || !byName[info.b.node] || isInternalLink(S.spec, l)) { out.push(null); return; }
      const group = pairs.get(pairKey(info.a.node, info.b.node));
      out.push(curve(info, A, B, fanSlot(group.indexOf(i)) * FAN, fp));
    });
    out.consoles = (S.spec.consoles || []).map((c, i) => {
      const A = S.pos[c[0]], B = S.pos[c[1]]; if (!A || !B || !byName[c[0]] || !byName[c[1]]) return null;
      const info = {idx: i, a: {node: c[0], iface: "console"}, b: {node: c[1], iface: "console"}};
      return curve(info, A, B, pairs.has(pairKey(c[0], c[1])) ? FAN * (fanSlot(pairs.get(pairKey(c[0], c[1])).length) || 1) : 0, fp);
    });
    return out;
  }, [S.spec, S.pos, fixed, topology]);
}

const TYPE_TEXT = {straight: "straight-through", crossover: "crossover", fiber: "fiber", serial: "serial", rollover: "rollover", coax: "coax", dac: "twinax"};
const Cable = memo(function Cable({tool, g, l, i, flight, cut, active, selected, admin, fault, reason}) {
  const {info, path} = g, at = g.at(0.5), type = linkCable(l), typed = type !== "auto";
  const lossy = info.shape && (info.shape.loss || info.shape.lossBack);
  const cls = ["cable"]; if (typed) cls.push("t-" + type); if (info.trunk) cls.push("trunk"); if (cut) cls.push("cut"); if (admin) cls.push("admin"); if (fault) cls.push("fault"); if (lossy) cls.push("lossy"); if (active) cls.push("active"); else if (flight) cls.push("flight");
  const style = cut || typed ? undefined : info.access ? {stroke: vlanColor(info.access)} : info.trunk ? {stroke: "var(--opr-trunk)"} : undefined;
  const title = `${l[0]} — ${l[1]}, ${info.delay} ms` + (typed ? `, ${TYPE_TEXT[type]} cable` : "") + (info.trunk ? `, trunk VLANs ${info.trunk === "all" ? "all" : info.trunk.join(", ")}` : info.access ? `, VLAN ${info.access}` : "") +
    (info.shape ? `, shaped ${info.shape.shape?.rate ?? ""}` : "") + (lossy ? ", lossy (frames can be dropped)" : "") + (admin ? " (shut down)" : cut ? " (unplugged)" : fault ? ` (down: ${reason})` : "") + (tool === "delete" ? " (click to delete)" : " (click for details)");
  const onClick = () => tool === "delete" ? deleteLink(i) : tool === "select" ? selectCable({kind: "link", i}) : undefined;
  const label = info.trunk ? `trunk ${info.trunk === "all" ? "all" : info.trunk.join(",")}` : info.access > 1 ? `VLAN ${info.access}` : null;
  const lw = label ? label.length * 5.4 + 10 : 0, nx0 = -(g.B.y - g.A.y) / g.d, ny0 = (g.B.x - g.A.x) / g.d, flip = ny0 > 1e-6 || (Math.abs(ny0) <= 1e-6 && nx0 < 0) ? -1 : 1;
  const lx = at.x + nx0 * flip * 13, ly = at.y + ny0 * flip * 13;   // the VLAN tag sits just above the middle of the cable (the paused envelope sits on it)
  // serial: a zig-zag at mid-cable, and a clock mark ("DCE") on the end that supplies the clock
  const dce = type === "serial" && l[3] && l[3].dce ? splitRef(l[3].dce) : null, dceSide = dce && (dce.node === info.a.node && dce.port === info.a.iface ? "a" : "b");
  const dEnd = dceSide === "a" ? info.a : info.b, dOff = (dceSide === "a" ? g.exA : g.exB) + 12 + (dEnd ? dEnd.iface.length * 5.6 + 9 : 0) + 30;   // beyond the port tag
  const dPos = Math.min(dOff, g.d * 0.3), dt = dce && g.d > 90 ? (dceSide === "a" ? dPos / g.d : 1 - dPos / g.d) : null, dq = dt !== null ? g.at(dt) : null, rad = g.angle * Math.PI / 180, side = dPos < dOff ? 17 : 0, dp = dq && {x: dq.x - Math.sin(rad) * side, y: dq.y + Math.cos(rad) * side};   // a short cable: the mark sits beside the cable, clear of the port light
  return <g className={`cable-group${selected ? " selected" : ""}`} data-link={i} data-cable={type}>
    {selected && <path className="cable-sel" d={path} />}
    <path className="cable-case" d={path} />
    <path className={cls.join(" ")} d={path} data-link={i} style={style} />
    {/* wide, invisible, on top: easy to click */}
    <path className="cable-hit" d={path} tabIndex={0} role="button"
      aria-label={`Cable ${l[0]} to ${l[1]}${typed ? `, ${TYPE_TEXT[type]}` : ""}, ${admin ? "shut down" : cut ? "unplugged" : fault ? "down" : "plugged in"}${selected ? ", selected" : ""}. Enter shows its details.`}
      onClick={onClick} onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); onClick(); } }} />
    <title>{title}</title>
    {admin ? <g className="cutmark shutmark" transform={`translate(${at.x},${at.y})`}>
        <circle r={11} className="shut-ring" /><path d="M-6 0H6" className="shut-bar" />
        <text y={25} textAnchor="middle" className="cut-label shut-label">shut down</text></g>
      : cut ? <g className="cutmark" transform={`translate(${at.x},${at.y})`}>
        <circle r={13} className="cut-gap" /><path d="M-5 -5L5 5M5 -5L-5 5" className="cut-x" />
        <path d="M-17 -9l6 5-5 4 6 5" className="cut-zig" transform="translate(0,0)" /><path d="M17 9l-6-5 5-4-6-5" className="cut-zig" />
        <text y={26} textAnchor="middle" className="cut-label">unplugged</text></g>
      : type === "serial" ? <g className="serial-mark" transform={`translate(${at.x},${at.y}) rotate(${g.angle})`}><path d="M-9 0L-5 -5.5 0 5.5 5 -5.5 9 0" className="zig-case" /><path d="M-9 0L-5 -5.5 0 5.5 5 -5.5 9 0" className="zig" /></g>
      : label ? <g className="vlan-tag" transform={`translate(${lx},${ly})`}><rect x={-lw / 2} y={-7} width={lw} height={14} rx={7} style={info.access ? {stroke: vlanColor(info.access)} : undefined} /><text y={3.5} textAnchor="middle">{label}</text></g> : null}
    {dp && !cut && <g className="dce-mark" transform={`translate(${dp.x},${dp.y})`} data-dce={l[3].dce}><title>{`${l[3].dce} is the DCE end: it sets the clock`}</title>
      <rect x={-19} y={-7.5} width={38} height={15} rx={7.5} /><circle cx={-10.5} cy={0} r={4.4} className="dce-face" /><path d="M-10.5 -2.4v2.4l1.8 1.1" className="dce-hands" /><text x={4} y={3.4} textAnchor="middle">DCE</text></g>}
  </g>;
});

/** A console cable: a thin light-blue dashed line that carries no packets. */
function ConsoleCable({S, g, c, i}) {
  const at = g.at(0.3), selected = !!S.selCable && S.selCable.kind === "console" && S.selCable.i === i;
  const onClick = () => S.tool === "delete" ? deleteConsole(i) : S.tool === "select" ? selectCable({kind: "console", i}) : undefined;
  return <g className={`cable-group console${selected ? " selected" : ""}`} data-console={i} data-cable="console">
    {selected && <path className="cable-sel" d={g.path} />}
    <path className="cable-console" d={g.path} />
    <path className="cable-hit" d={g.path} tabIndex={0} role="button" aria-label={`Console cable from ${c[0]} to ${c[1]}${selected ? ", selected" : ""}. Enter shows its details.`}
      onClick={onClick} onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); onClick(); } }} />
    <title>{`Console cable ${c[0]} to ${c[1]}: carries no packets (${S.tool === "delete" ? "click to delete" : "click for details"})`}</title>
    <g className="console-tag" transform={`translate(${at.x},${at.y})`}><rect x={-21} y={-7} width={42} height={14} rx={7} /><text y={3.4} textAnchor="middle">console</text></g>
  </g>;
}

const PORT_GLYPH = {blocking: "M-2 -2L2 2M2 -2L-2 2", blocked: "M-2 -2L2 2M2 -2L-2 2", fault: "M-2 -2L2 2M2 -2L-2 2", listening: "M-2.2 0H2.2", learning: "M-2.2 0H2.2", down: "M-2.2 0H2.2"};   // cross: blocked or down, bar: listening, learning or unplugged, none: forwarding
/** The port light and name tag at one end of a cable, just outside the device. */
const PortEnd = memo(function PortEnd({g, end, side, labelScale, tag, st, isSwitch, fault, admin, reason, cut}) {
  const u = side === "a" ? g.uA : g.uB, ex = side === "a" ? g.exA : g.exB, P = side === "a" ? g.A : g.B;
  const lightD = ex + 5;
  const label = {fault: `down: ${reason}`, forwarding: "forwarding", learning: "learning", listening: "listening", blocking: "blocked", blocked: "blocked", disabled: "disabled", admin: "shut down (administratively)", down: "down (cable unplugged)"}[st] || st;
  const stc = st === "forwarding" && !isSwitch ? "up" : st;
  return <>
    <circle className={`port-dot port-light ${st}`} cx={P.x + u.x * lightD} cy={P.y + u.y * lightD} r={4.6} data-port={`${end.node}:${end.iface}`} data-state={stc}>
      <title>{`${end.node} ${end.iface}: ${fault || admin ? label : !isSwitch && !cut ? "up" : label}`}</title></circle>
    {PORT_GLYPH[st] && <path className={`port-glyph ${st}`} d={PORT_GLYPH[st]} transform={`translate(${P.x + u.x * lightD},${P.y + u.y * lightD})`} />}   {/* a mark inside the light, so the state is not told by colour alone */}
    {tag && <g className="port-tag">
      <line className="port-lead" x1={tag.x0} y1={tag.y0} x2={tag.x} y2={tag.y} strokeWidth={labelScale * .7} />
      <g transform={`translate(${tag.x},${tag.y}) scale(${labelScale})`}>
        <rect x={-tag.width/2} y={-8} width={tag.width} height={16} rx={4} />
        <text y={4} textAnchor="middle">{tag.text}</text>
      </g>
    </g>}
  </>;
});

const CablePorts = memo(function CablePorts({g, link, tags, labelScale}) {
  const port = side => <PortEnd {...link.status} {...link[side]} g={g} end={g.info[side]} side={side} labelScale={labelScale} tag={tags[side]} />;
  return <g>{port("a")}{port("b")}</g>;
});

// ---------------------------------------------------------------- devices

/** A click or Enter on a device. One that is let go keeps the keyboard focus but is no longer what Delete and Copy take (App.jsx). */
function chooseDevice(device, name, extend) {
  (extend ? toggleSelected : select)(name);
  device.toggleAttribute("data-dropped", !selection().includes(name));
}

/** Keyboard on a focused device: Enter/Space select (with Shift: add to the selection), C opens its console, arrows move it (Shift: bigger steps),
 *  Escape clears the selection. With Ctrl, Cmd or Alt a key is a shortcut for the page or the browser (App.jsx copies and pastes). */
function nodeKey(e, tool, name, p) {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const step = e.shiftKey ? 40 : 10, d = {ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step]}[e.key];
  if (d) { e.preventDefault(); e.stopPropagation();
    // the arrows stop at the edge of the canvas, and do not pull back a device that is already outside it
    const within = (v, was, low, high) => Math.max(Math.min(low, was), Math.min(Math.max(high, was), v));
    moveNode(name, {x: within(p.x + d[0], p.x, 30, 870), y: within(p.y + d[1], p.y, 30, 530)}); }
  else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); if (tool === "select") chooseDevice(e.currentTarget, name, e.shiftKey); else toolClick(name, anchorOf(e.currentTarget)); }
  else if (e.key === "c" || e.key === "C") { e.preventDefault(); openConsole(name); }
}

/** The device's box on screen: where the port picker opens. */
const anchorOf = el => { const r = el.getBoundingClientRect(); return {x: r.left, y: r.top, w: r.width, h: r.height}; };

function startDrag(e, name) {
  if (e.button !== 0 || !e.isPrimary) return;
  const device = e.currentTarget, svg = device.ownerSVGElement, vp = svg.querySelector(".viewport"), pt = svg.createSVGPoint(), start = {x: e.clientX, y: e.clientY}; let moved = false;
  const toSvg = ev => { pt.x = ev.clientX; pt.y = ev.clientY; return pt.matrixTransform(vp.getScreenCTM().inverse()); };
  const move = ev => { if (ev.pointerId !== e.pointerId) return; if (!moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > 4) {
      moved = true;
      device.setPointerCapture(ev.pointerId);
    }
    if (!moved) return; const q = toSvg(ev); moveNode(name, {x: Math.round(q.x), y: Math.round(q.y)}, false); };
  const up = ev => {
    if (ev.pointerId !== e.pointerId) return;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    if (moved) saveLayout(); else if (ev.type === "pointerup") chooseDevice(device, name, ev.shiftKey || ev.ctrlKey || ev.metaKey);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
}

const Device = memo(function Device({tool, n, compact, labelScale, p, selected, pending, busy, dead}) {
  if (!p) return null;
  const fp = footprint(n), cap = caption(n), more = furtherCaption(n);
  const cls = `node ${n.kind}${selected ? " selected" : ""}${pending ? " pending" : ""}${busy ? " busy" : ""}`;
  const hw = fp.hw + 9, hh = fp.hh + 9;
  return <g className={dead ? `${cls} unpowered` : cls} data-node={n.name} transform={`translate(${p.x},${p.y})${compact ? ` scale(${COMPACT_STATION})` : ""}`} tabIndex={0} role="button"
    aria-label={`${n.kind} ${n.name}${dead ? ", no power" : cap ? `, ${cap}${more ? `, also ${more}` : ""}` : ""}${selected ? ", selected" : ""}. Enter selects, Shift+Enter selects more than one, double-click opens its device window, C opens the console, arrow keys move it.`}
    onPointerDown={e => {
      if (e.button !== 0) return;
      if (tool === "select") startDrag(e, n.name);
      else toolClick(n.name, anchorOf(e.currentTarget));
    }}
    onBlur={e => { if (document.activeElement !== e.currentTarget) e.currentTarget.removeAttribute("data-dropped"); }}
    onDoubleClick={e => { e.currentTarget.focus(); openDeviceDefault(n.name); }} onKeyDown={e => nodeKey(e, tool, n.name, p)}>
    <rect className="halo" x={-hw} y={-hh} width={hw * 2} height={hh * 2} rx={14} />
    <rect className="node-hit" x={-0.5} y={-0.5} width={1} height={1} />
    <DeviceIcon node={n} />
    <text className="name" transform={`translate(0,${fp.hh}) scale(${labelScale})`} y={15}>{deviceLabel(n)}</text>
    {" " /* so that the two lines are two words, as they look */}
    {(dead || cap) && <text className="sub" transform={`translate(0,${fp.hh}) scale(${labelScale})`} y={32}>{dead ? "No power" : cap}</text>}
    {!dead && more && " "}
    {!dead && more && <text className="sub" transform={`translate(0,${fp.hh}) scale(${labelScale})`} y={47}>{more}</text>}
  </g>;
});

// ---------------------------------------------------------------- packets

const ease = f => f < .5 ? 2 * f * f : 1 - (-2 * f + 2) ** 2 / 2;
/** Progress 0..1 of the frames of this step along their cables. Playing: eases over most of the step interval (repeating per step). Paused or reduced motion: mid-cable. */
function useProgress(key, dur, playing) {
  const [cur, setCur] = useState({key, p: 0.5});
  useEffect(() => {
    if (!playing || !dur) { setCur({key, p: 0.5}); return; }
    let raf; const t0 = performance.now();
    const frame = now => { const f = Math.min(1, (now - t0) / dur); setCur({key, p: ease(f)}); if (f < 1) raf = requestAnimationFrame(frame); };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [key, dur, playing]);
  return cur.key === key ? cur.p : playing && dur ? 0 : 0.5;
}

/** The frames in flight at the current step: it and its neighbours put on the wire at the same instant (a broadcast flooded out of several ports), minus hidden protocols. */
function flightOf(S) {
  const steps = S.sim.steps, cur = steps[S.step]; if (!cur) return [];
  let a = S.step, b = S.step;
  while (a > 0 && steps[a - 1].t === cur.t) a--;
  while (b < steps.length - 1 && steps[b + 1].t === cur.t) b++;
  const out = []; for (let i = a; i <= b; i++) if (i === S.step || shown(S, steps[i])) out.push(steps[i]);
  return out;
}

/** Where each PDU still on the network is at the step shown: its newest frame up to that step, on the cable while that frame is in flight, at the device
 *  it was delivered to once the frame has arrived. A PDU that has ended (or not started yet) at that moment is not drawn. */
function pduMarkers(S) {
  const steps = S.sim.steps, cur = steps[S.step], now = cur ? cur.t : S.sim.t, out = [];
  if (!cur) return out;
  S.sim.actions.forEach((a, k) => {
    if (!a.pdu || a.first > S.step || (!a.pending && a.end < now)) return;
    for (let i = S.step, n = 0; i >= a.first && n < 600; i--, n++) if (steps[i].action === k) { if (i !== S.step) out.push({st: steps[i], arrived: steps[i].arrive <= now}); return; }
  });
  return out;
}

function PacketLayer({S, G}) {
  const flight = flightOf(S), cur = S.sim.steps[S.step], marks = pduMarkers(S);
  const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const dur = reduced ? 0 : playbackInterval() * 0.85;
  const p = useProgress(cur ? cur.i : "", dur, S.playing);
  const seen = {}, nOf = new Map(flight.map(st => [st.i, seen[st.link] = (seen[st.link] ?? -1) + 1])), ordered = [...flight].sort((x, y) => (x.i === S.step) - (y.i === S.step));   // the current frame is drawn last, on top
  return <g className="packets">{marks.map(({st, arrived}) => {
    const g = G[st.link]; if (!g) return null;
    const fwd = g.info.a.node === st.from && g.info.a.iface === st.fromIf, t0 = g.exA / g.d, t1 = 1 - g.exB / g.d;
    const point = q => { const u = fwd ? q : 1 - q, c = g.at(t0 + (t1 - t0) * u); return {x: c.x, y: c.y}; };
    return <PacketToken key={"pdu" + st.i} kind={st.kind} point={point} progress={arrived ? 0.96 : 0.5} step={st.i} pdu />;
  })}{ordered.map(st => {
    if (st.kind === "802.11") {
      const a = S.pos[st.from], b = S.pos[st.to] ?? a;
      if (!a) return null;
      const point = q => ({x: a.x + (b.x - a.x) * q, y: a.y + (b.y - a.y) * q});
      return <PacketToken key={st.i} kind={st.kind} point={point} progress={p} step={st.i} current={st.i === S.step}/>;
    }
    const g = G[st.link]; if (!g) return null;
    const n = nOf.get(st.i);   // frames on one cable at the same moment trail each other a little
    const fwd = g.info.a.node === st.from && g.info.a.iface === st.fromIf, t0 = g.exA / g.d, t1 = 1 - g.exB / g.d;
    const point = q => { const f = Math.max(0, Math.min(1, q - n * .1)), u = fwd ? f : 1 - f, c = g.at(t0 + (t1 - t0) * u); return {x: c.x, y: c.y}; };
    return <PacketToken key={st.i} kind={st.kind} point={point} progress={p} step={st.i} current={st.i === S.step} lost={st.lost}
      opacity={S.playing && p > .94 ? Math.max(0, (1 - p) * 16) : 1} />;
  })}</g>;
}

function WirelessLinks({S}) {
  const radio = liveNetwork()?.wireless;
  const ap = radio?.aps().find(ap => ap.node === S.selected);
  const center = ap && S.pos[ap.node];
  return <g>
    {center && <circle className="wireless-range" cx={center.x} cy={center.y} r={ap.range * MAP_UNITS_PER_METRE} />}
    {radio?.stations().map(station => {
      const a = S.pos[station.node], b = S.pos[station.ap];
      if (!a || !b) return null;
      const label = `${station.node} to ${station.ap} · ${stationLabel(station.state)}${station.signal === undefined ? "" : ` · ${station.signal} dBm`}${station.rate ? ` · ${station.rate} Mb/s` : ""}`;
      return <line key={station.node} className={`wireless-link${station.state === "associated" ? "" : " down"}`}
        x1={a.x} y1={a.y} x2={b.x} y2={b.y} role="img" aria-label={label}><title>{label}</title></line>;
    })}
  </g>;
}

// ---------------------------------------------------------------- zoom and pan

function fitView(network, {width, height, inset}) {
  const {x, y, width: w, height: h} = network.getBBox();
  const usableHeight = height - inset;
  const k = w && h
    ? Math.min(1.7, (width - 28) / w, (usableHeight - 28) / h)
    : Math.min(1, width / W, usableHeight / H);
  return {k, x: W / 2 - (w ? x + w / 2 : W / 2) * k, y: H / 2 - (h ? y + h / 2 : H / 2) * k};
}

function zoomAt(t, factor, x = W / 2, y = H / 2) {
  const k = Math.max(Math.min(t.k, .1), Math.min(3.5, t.k * factor));
  return {k, x: x - (x - t.x) * (k / t.k), y: y - (y - t.y) * (k / t.k)};
}

/** The cable being made: a line from the port picked first that follows the mouse, in the cable's own look. */
function RubberBand({S, mouse}) {
  const p = S.pending, A = p && S.pos[p.node], n = p && S.spec.nodes.find(x => x.name === p.node);
  if (!A || !n || !mouse) return null;
  const d = Math.hypot(mouse.x - A.x, mouse.y - A.y); if (d < 6) return null;
  const ux = (mouse.x - A.x) / d, uy = (mouse.y - A.y) / d, ex = Math.min(exitDist(footprint(n), ux, uy), d), sx = A.x + ux * ex, sy = A.y + uy * ex;
  const tag = p.port ? p.port : null, tw = tag ? tag.length * 7.6 + 9 : 0;
  return <g className={`rubber t-${S.cableType}`} pointerEvents="none">
    <line className="rubber-case" x1={sx} y1={sy} x2={mouse.x} y2={mouse.y} /><line className="rubber-line" x1={sx} y1={sy} x2={mouse.x} y2={mouse.y} />
    <circle className="rubber-dot" cx={sx} cy={sy} r={4.6} />
    {tag && <g className="port-tag" transform={`translate(${sx + ux * (12 + tw / 2 * Math.abs(ux))},${sy + uy * 12 + (uy >= 0 ? 8 : -8) * Math.abs(uy)})`}><rect x={-tw / 2} y={-8} width={tw} height={16} rx={4} /><text y={4} textAnchor="middle">{tag}</text></g>}
    <circle className="rubber-end" cx={mouse.x} cy={mouse.y} r={3} />
  </g>;
}

export default function NetMap() {
  const phone = usePhone();
  const S = useMapStore(), svgRef = useRef(null), wrapRef = useRef(null), networkRef = useRef(null), controlsRef = useRef(null);
  const [mouse, setMouse] = useState(null);
  const [size, setSize] = useState({width: W, height: H, inset: 48});
  const [tf, setTf] = useState({k: 1, x: 0, y: 0});
  const manualView = useRef(false), tfRef = useRef(tf);
  tfRef.current = tf;
  const ok = !!(S.spec && S.sim);
  const {width, height, inset} = size;
  const viewLeft = (W - width) / 2, viewTop = (H - height + inset) / 2;
  const viewBox = `${viewLeft} ${viewTop} ${width} ${height}`;
  const updateView = next => {
    manualView.current = true;
    setTf(next);
  };

  useLayoutEffect(() => {
    if (!ok) return;
    const svg = svgRef.current, controls = controlsRef.current;
    const resize = () => {
      const width = svg.clientWidth, height = svg.clientHeight, inset = controls.offsetHeight + 20;
      if (!width || height <= inset + 28) return;
      setSize(old => old.width === width && old.height === height && old.inset === inset ? old : {width, height, inset});
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(svg);
    observer.observe(controls);
    return () => observer.disconnect();
  }, [ok]);

  // On a laptop the map takes the height left between the tools and the playback bar, however many lines the bars above it wrap to.
  useLayoutEffect(() => {
    if (!ok) return;
    const svg = svgRef.current, dock = document.querySelector(".play-dock");
    const fill = () => svg.style.setProperty("--map-room",
      `${Math.floor(innerHeight - svg.getBoundingClientRect().top - scrollY - dock.offsetHeight - 8)}px`);
    fill();
    const observer = new ResizeObserver(fill);
    for (const el of [document.querySelector(".bar"), svg.closest(".stage"), dock]) if (el) observer.observe(el);
    window.addEventListener("resize", fill);
    return () => { observer.disconnect(); window.removeEventListener("resize", fill); };
  }, [ok, S.mode]);

  // Names grow back as the map is drawn smaller. With many devices they would grow into each other, so there they stop where the room ends.
  const crowded = !!S.spec && S.spec.nodes.length > 30;
  // Reuse the resting scale and cable geometry until pointerup, even when crossing another device.
  const resting = useRef(null);
  const fixed = S.dragging && resting.current?.spec === S.spec ? resting.current : null;
  const compact = useMemo(() => fixed?.compact ?? compactStations(S.spec, S.pos), [S.spec, S.pos, fixed]);
  const room = useMemo(() => crowded && !fixed ? labelRoom(S.spec, S.pos, compact, S.savedPositions) : MAX_LABEL_SCALE, [S.spec, S.pos, fixed, compact, S.savedPositions]);
  const labelScale = fixed?.scale ?? Math.min(room, Math.max(1, 1 / tf.k));
  const near = fixed?.near ?? (crowded && room < 1.5);
  const G = useGeometry(S, fixed), loadKey = S.project;
  const tags = useMemo(() => portLabels(S.spec, S.pos, G, labelScale, footprint, fixed, near), [G, labelScale, fixed, near]);
  useLayoutEffect(() => {
    if (!S.dragging) resting.current = {spec: S.spec, scale: labelScale, geometry: G, tags, near, compact};
  }, [S.dragging, S.spec, labelScale, G, tags, near, compact]);
  // A paste reveals the whole group once, without panning to the first device.
  const lastPlacement = useRef(null), focusingGroup = useRef(false);
  const justPlaced = useRef(false);
  const pasting = S.placementFocus?.pasted && lastPlacement.current !== S.placementFocus;
  // Fit measures the drawing as it is, and labels grow as the drawing shrinks: measure again until the two agree.
  useLayoutEffect(() => {
    if (!ok || pasting || S.dragging || manualView.current) return;
    const next = fitView(networkRef.current, size);
    if (next.k < tf.k - .005) setTf(next);
  }, [labelScale, tags]);
  useLayoutEffect(() => { manualView.current = false; }, [loadKey, ok]);
  useLayoutEffect(() => {
    if (ok && !manualView.current) setTf(fitView(networkRef.current, size));
  }, [loadKey, ok, size]);

  useEffect(() => {
    if (!ok) return;
    const svg = svgRef.current;
    const wheel = e => {
      e.preventDefault();
      const point = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM().inverse());
      updateView(t => zoomAt(t, Math.exp(-e.deltaY * .0015), point.x, point.y));
    };
    // React's wheel listener is passive.
    svg.addEventListener("wheel", wheel, {passive: false});
    return () => svg.removeEventListener("wheel", wheel);
  }, [ok]);

  const reveal = target => {
    const svg = svgRef.current;
    const r = svg.getBoundingClientRect(), margin = 6;
    const left = r.left + svg.clientLeft, top = r.top + svg.clientTop;
    let bounds = target.getBoundingClientRect();
    if (target.matches(".cable-hit")) {
      // Use a point on the cable itself, including when it curves away from its bounding box's center.
      const middle = target.getPointAtLength(target.getTotalLength() / 2).matrixTransform(target.getScreenCTM());
      bounds = {left: middle.x - 12, right: middle.x + 12, top: middle.y - 12, bottom: middle.y + 12};
    }
    const shift = (start, end, min, max) =>
      end - start > max - min ? (min + max - start - end) / 2 : start < min ? min - start : end > max ? max - end : 0;
    const dx = shift(bounds.left, bounds.right, left + margin, left + width - margin);
    const dy = shift(bounds.top, bounds.bottom, top + margin, top + height - inset - margin);
    if (dx || dy) updateView(t => ({...t, x: t.x + dx, y: t.y + dy}));
    // Keep the focused part of the map above the sticky playback controls when the page scrolls.
    const focusY = (bounds.top + bounds.bottom + 2 * dy) / 2;
    const playback = document.querySelector(".play-dock");
    const visibleBottom = getComputedStyle(playback).position === "sticky"
      ? Math.min(innerHeight, playback.getBoundingClientRect().top)
      : innerHeight;
    if (focusY - 12 < 0) window.scrollBy(0, focusY - 12);
    else if (focusY + 12 > visibleBottom) window.scrollBy(0, focusY + 12 - visibleBottom);
  };
  useLayoutEffect(() => {
    lastPlacement.current = S.placementFocus;
    if (!S.placementFocus) return;
    const device = svgRef.current?.querySelector(`.node[data-node="${CSS.escape(S.placementFocus.name)}"]`);
    if (device) {
      focusingGroup.current = pasting;
      device.focus({preventScroll: true});
      focusingGroup.current = false;
      if (S.placementFocus.pasted) {
        const svg = svgRef.current, map = svg.getBoundingClientRect();
        const outside = [...svg.querySelectorAll(".node.selected")].some(node => {
          const b = node.getBoundingClientRect();
          return b.left < map.left || b.right > map.right || b.top < map.top || b.bottom > map.bottom - inset;
        });
        if (outside) {
          manualView.current = false;
          setTf(fitView(networkRef.current, size));
        }
      } else if (!device.matches(":focus-visible")) reveal(device);
    }
  }, [S.placementFocus]);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (!pasting && svgRef.current?.contains(active) && active.matches(".node:focus-visible")) reveal(active);
  }, [S.pos]);

  setViewCorner(() => {
    const t = tfRef.current;
    return {x: Math.round((viewLeft + 16 - t.x) / t.k), y: Math.round((viewTop + 16 - t.y) / t.k)};
  });
  // Positions change during a drag, but the link status and port lights
  // depend only on the network and the current simulation snapshot.
  const links = useMemo(() => {
    if (!ok) return [];
    const switches = new Set(S.spec.nodes.filter(n => n.kind === "switch").map(n => n.name));
    return S.spec.links.map((link, i) => {
      const cut = S.cut.has(i), {up, admin, reason} = linkState(linkView(S, i));
      const fault = !up && !cut && !admin;
      const light = ref => {
        const {node, port} = splitRef(ref), isSwitch = switches.has(node);
        const st = admin ? "admin" : cut ? "down" : fault ? "fault" : isSwitch ? portState(S, node, port) : "forwarding";
        return {isSwitch, st};
      };
      return {status: {cut, admin: !!admin, fault, reason}, a: light(link[0]), b: light(link[1])};
    });
  }, [ok, S.spec, S.cut, S.shut, S.an, S.sim, S.step]);
  if (!ok) return <svg id="map" viewBox={viewBox} />;
  // The browser sends a click after the pointer that placed something. By then the tool is Select again, so what lies under it must not get that click.
  const pan = e => {   // drag on empty space moves the view; a plain click places the armed device
    // While something is being placed, a cable or a wall's edge under the pointer does not take the click.
    const placing = S.tool === "note" || (S.tool === "place" && S.placing);
    if (e.button !== 0 || !e.isPrimary || e.target.closest(placing ? ".node, .packet-token, .annotation" : ".node, .cable-hit, .packet-token, .annotation, .wall")) return;
    const svg = svgRef.current, t0 = tfRef.current, sx = e.clientX, sy = e.clientY;
    let moved = false;
    const move = ev => {
      if (ev.pointerId !== e.pointerId) return;
      moved ||= Math.hypot(ev.clientX - sx, ev.clientY - sy) > 3;
      if (moved) updateView({...t0, x: t0.x + ev.clientX - sx, y: t0.y + ev.clientY - sy});
    };
    const up = ev => {
      if (ev.pointerId !== e.pointerId) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      svg.classList.remove("panning");
      if (moved || ev.type !== "pointerup") return;
      if (placing) {
        justPlaced.current = true;
        const vp = svg.querySelector(".viewport");
        (S.tool === "note" ? placeNote : placeDevice)(new DOMPoint(ev.clientX, ev.clientY).matrixTransform(vp.getScreenCTM().inverse()));
      } else { clearSelection(); svg.focus({preventScroll: true}); }
    };
    svg.classList.add("panning");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  const flight = new Set(flightOf(S).map(s => s.link));
  const track = e => {   // while cabling, the rubber band follows the mouse (in map units)
    if (S.tool !== "cable") return;
    const svg = svgRef.current, vp = svg.querySelector(".viewport"), pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY;
    const q = pt.matrixTransform(vp.getScreenCTM().inverse()); setMouse({x: q.x, y: q.y});
  };
  const step = S.sim.steps[S.step], current = S.mode === "sim" && step;
  // Pass just the visible state to each memoized SVG element. A new clock snapshot
  // rarely changes more than a few lights or the highlighted packet path.
  return <div className="map-wrap" ref={wrapRef}>
    <span id="map-help" hidden>Tab to move between devices and cables. Use Zoom in, Zoom out, or Fit to change the view.</span>
    <svg id="map" ref={svgRef} viewBox={viewBox} className={`tool-${S.tool}${S.tool === "cable" ? ` cabling t-${S.cableType}` : ""}`} onPointerMove={track} role="region" aria-label="Network map" aria-describedby="map-help" tabIndex={-1} onPointerDown={pan}
      onPointerDownCapture={() => { justPlaced.current = false; }} onClickCapture={e => { if (justPlaced.current) e.stopPropagation(); justPlaced.current = false; }}
      onFocus={e => { if (!focusingGroup.current && e.target.matches(".node:focus-visible, .cable-hit:focus-visible, .annotation:focus-visible")) reveal(e.target); }}>
      <defs><pattern id="mapgrid" width={24} height={24} patternUnits="userSpaceOnUse"><circle cx={1} cy={1} r={1} className="grid-dot" /></pattern></defs>
      <g className="viewport" transform={`translate(${tf.x} ${tf.y}) scale(${tf.k})`}>
        <rect className="canvas" x={-4000} y={-4000} width={8000} height={8000} fill="url(#mapgrid)" />
        <g ref={networkRef} className="network">
          <Annotations />
          <Walls />
          <WirelessLinks S={S} />
          <g className="links">{(S.spec.consoles || []).map((c, i) => G.consoles[i] ? <ConsoleCable key={"c" + i} S={S} g={G.consoles[i]} c={c} i={i} /> : null)}
            {S.spec.links.map((l, i) => G[i] ? <Cable key={i} {...links[i].status} tool={S.tool} g={G[i]} l={l} i={i}
              flight={flight.has(i)} active={step?.link === i} selected={S.selCable?.kind === "link" && S.selCable.i === i} /> : null)}</g>
          <g className="ports">{G.map((g, i) => g && <CablePorts key={i} g={g} link={links[i]} tags={tags[i]} labelScale={labelScale} />)}</g>
          <g className="nodes">{S.spec.nodes.filter(n => !homeRouterOfPart(S.spec, n.name)).map(n =>
            <Device compact={compact.has(n.name)} labelScale={compact.has(n.name) ? 1 : labelScale} key={n.name} n={n} p={S.pos[n.name]} tool={S.tool}
              selected={S.selected === n.name || S.also.includes(n.name)} pending={S.pending?.node === n.name} busy={step?.to === n.name}
              dead={!!currentState(S)?.[n.name]?.unpowered} />)}</g>
        </g>
        <PacketLayer S={S} G={G} />
        {S.tool === "cable" && <RubberBand S={S} mouse={mouse} />}
      </g>
    </svg>
    <div className="map-controls" ref={controlsRef} role="group" aria-label="Map view">
      {phone && <HistoryButtons />}
      <button id="zoomIn" title="Zoom in" aria-label="Zoom in" onClick={() => updateView(t => zoomAt(t, 1.25))}>+</button>
      <button id="zoomOut" title="Zoom out" aria-label="Zoom out" onClick={() => updateView(t => zoomAt(t, 1 / 1.25))}>−</button>
      <button id="fit" title="Fit the network to the view" onClick={() => { manualView.current = false; setTf(fitView(networkRef.current, size)); }}>Fit</button>
    </div>
    {current && <div className="map-event"><b>Frame {current.i + 1} · {kindName(current.kind)}</b> {current.from}:{current.fromIf} → {current.to}:{current.toIf} · {current.desc}</div>}
    <CableCard tf={tf} wrap={wrapRef} />
    <AnnotationCard tf={tf} />
    <WallCard tf={tf} />
    <Inspector />
  </div>;
}
