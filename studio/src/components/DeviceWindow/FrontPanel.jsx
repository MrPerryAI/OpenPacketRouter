// The front panel of a hardware model (engine/src/models.js), drawn as flat technical art in the style of assets/icons: a teal face with a cream
// inset, dark RJ-45 sockets with a latch notch and gold contacts, SFP cages, serial connectors. Every port has a link light:
// green connected, amber blocked by spanning tree, red err-disabled or a wrong cable, off notconnect. Hover shows what a port is and what it
// is plugged into; a click selects it (the Physical tab then shows its details).
import {useState} from "react";
import {MODELS} from "../../../../engine/src/models.js";

const LED_TEXT = {green: "link up", amber: "blocked by spanning tree", red: "fault", off: "no link"};

/** Where everything goes. Units are SVG user units; the SVG scales to its box. */
export function layoutPanel(node, ports) {
  const model = MODELS[node.model], kind = node.kind;
  if (kind === "host" || kind === "server") return layoutNic(ports);
  const items = [], EAR = 16, BADGE = 104, CELL = 33, GAPG = 10;
  if (kind === "modem" || kind === "cloud") {   // a few ports of different kinds, each drawn as its own socket
    const type = {catv: "coax", cellular: "antenna", pon: "sfp"};
    ports.forEach((p, i) => items.push({p, type: type[p.media] || "rj45", x: EAR + BADGE + 16 + i * 62, y: 31, w: type[p.media] === "sfp" ? 40 : 30, h: 24, label: p.short, uplink: true}));
    const x = EAR + BADGE + 8 + ports.length * 62 + 8;
    return {W: x + 10 + EAR, H: 80, items, ears: true, inset: [EAR + BADGE, 10, x - EAR - BADGE, 60], title: model.title, kind, two: false};
  }
  if (kind === "router") {
    const copper = ports.filter(p => p.media !== "serial"), serial = ports.filter(p => p.media === "serial");
    let x = EAR + BADGE + 8;
    copper.forEach((p, i) => { items.push({p, type: p.media === "fiber" ? "sfp" : "rj45", x: x + i * 46, y: 31, w: 30, h: 24, label: p.short}); });
    x += copper.length * 46 + 4;
    const wanX = x + 6;
    serial.forEach((p, i) => { items.push({p, type: "serial", x: wanX + i * 60, y: 31, w: 46, h: 24, label: p.short}); });
    x = wanX + serial.length * 60 + 10;
    const W = x + 80 + EAR;
    return {W, H: 80, items, ears: true, inset: [EAR + BADGE, 10, x - EAR - BADGE, 60], divider: [wanX - 7], wan: serial.length ? [wanX - 3, 10, serial.length * 60 + 2] : null, console: [x + 14, 31], vents: [x + 14, 12], title: model.title, kind, two: false};
  }
  // switches: access ports in one row (up to 12) or two (odd on top, even below), uplinks on the right
  const access = ports.filter(p => p.role === "access"), up = ports.filter(p => p.role !== "access");
  const two = access.length > 12, cols = two ? Math.ceil(access.length / 2) : access.length, rows = two ? 2 : 1;
  const x0 = EAR + BADGE + 8, colX = c => x0 + c * CELL + Math.floor(c / 4) * GAPG;
  access.forEach((p, i) => { const c = two ? Math.floor(i / 2) : i, r = two ? i % 2 : 0; items.push({p, type: "rj45", x: colX(c) + 4, y: r ? 56 : 31, w: 24, h: 21, flip: !!r, label: String(p.short).split("/").pop(), numAt: r ? "below" : "above"}); });
  const accessEnd = colX(cols - 1) + CELL + 4;
  let x = accessEnd + 6, upBox = null;
  if (up.length) {
    const fiber = up.every(p => p.media === "fiber"), cw = fiber ? 56 : CELL + 8, ucols = two ? Math.ceil(up.length / 2) : up.length;
    const ux = x + 12;
    up.forEach((p, i) => {
      const c = two ? Math.floor(i / 2) : i, r = two ? i % 2 : 0;
      items.push(fiber ? {p, type: "sfp", x: ux + c * cw + 4, y: r ? 56 : 31, w: 46, h: 21, flip: !!r, label: p.short, numAt: r ? "below" : "above"}
        : {p, type: "rj45", x: ux + c * cw + 4, y: r ? 56 : 31, w: 24, h: 21, flip: !!r, label: p.short, numAt: r ? "below" : "above", uplink: true});
    });
    upBox = [x + 4, 10, ucols * cw + 16];
    x = upBox[0] + upBox[2];
  }
  const H = two ? 112 : 72;
  return {W: x + 10 + EAR, H, items, ears: true, inset: [EAR + BADGE, 10, accessEnd - EAR - BADGE + 2, H - 20], upBox, console: null, title: model.title, kind, two, uplinkLabel: up.length ? (up.every(p => p.media === "fiber") ? "SFP" : "UPLINK") : null, rowsN: rows};
}

function layoutNic(ports) {
  const items = ports.map((p, i) => ({p, type: "rj45", x: 174 + i * 60, y: 40, w: 32, h: 28, label: p.short}));
  return {W: 262 + (ports.length - 1) * 60, H: 96, items, ears: false, inset: [128, 12, 124 + (ports.length - 1) * 60, 72], nic: true, kind: "nic", two: false};
}

function Rj45({it, led}) {
  const {w, h, flip} = it, s = w / 24;
  return <g transform={`translate(${it.x},${it.y}) ${flip ? `translate(0,${h}) scale(${s},${-h / 21})` : `scale(${s},${h / 21})`}`}>
    <path className="sock" d="M0 5h6V1h12v4h6v16H0z" />
    <path className="sock-in" d="M3 7h18v9H3z" />
    {[0, 1, 2, 3, 4, 5, 6, 7].map(k => <rect key={k} className="contact" x={4 + k * 2.1} y={9} width={1.1} height={6} />)}
    <title>{led}</title>
  </g>;
}
function Sfp({it, connected}) {
  const {w, h, flip} = it;
  return <g transform={`translate(${it.x},${it.y}) ${flip ? `translate(0,${h}) scale(1,-1)` : ""}`}>
    <rect className="cage" x={0} y={0} width={w} height={h} rx={2} />
    <rect className="slot" x={3} y={3} width={w - 6} height={h - 6} rx={1} />
    {connected ? <><rect className="module" x={6} y={4.5} width={w - 12} height={h - 9} rx={1} />
      <circle className="ferrule" cx={w / 2 - 5} cy={h / 2} r={2.6} /><circle className="ferrule" cx={w / 2 + 5} cy={h / 2} r={2.6} />
      <rect className="bail" x={w - 7} y={2} width={3} height={h - 4} rx={1} /></>
      : <rect className="dust" x={6} y={5} width={w - 12} height={h - 10} rx={1} />}
  </g>;
}
function Serial({it}) {
  const {w, h} = it, s = w / 44;
  return <g transform={`translate(${it.x},${it.y}) scale(${s},${h / 21})`}>
    <path className="serial-shell" d="M0 4q0-4 4-4h36q4 0 4 4l-4 13q-1 4-5 4H9q-4 0-5-4z" />
    <path className="sock" d="M8 4h28l-3 11H11z" />
    {[0, 1, 2, 3, 4, 5].map(k => <rect key={k} className="contact" x={13 + k * 3.4} y={9} width={1.1} height={4} />)}
    <circle className="screw" cx={4} cy={10.5} r={2.2} /><circle className="screw" cx={40} cy={10.5} r={2.2} />
  </g>;
}

function Port({it, selected, onSelect, onHover}) {
  const {p} = it, cx = it.x + it.w / 2, ledY = it.flip ? it.y + it.h + 6 : it.y - 6;
  const numY = it.numAt === "below" ? it.y + it.h + 15 : it.y - 12, noNum = it.type === "serial" || it.type === "rj45" && it.w > 24 || it.uplink;
  const text = `${p.name}: ${p.status}${p.linkedTo ? `, to ${p.linkedToShort}` : ""}`;
  return <g className={`port-g ${p.led}${selected ? " sel" : ""}`} role="button" tabIndex={0} data-port={p.name} data-status={p.status} data-led={p.led} aria-label={text} aria-pressed={selected}
    onClick={() => onSelect(p.name)} onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(p.name); } }}
    onMouseEnter={() => onHover({p, x: cx, y: it.flip ? it.y + it.h + 20 : it.y - 14, below: !!it.flip})} onMouseLeave={() => onHover(null)} onFocus={() => onHover({p, x: cx, y: it.flip ? it.y + it.h + 20 : it.y - 14, below: !!it.flip})} onBlur={() => onHover(null)}>
    <rect className="hit" x={it.x - 4} y={Math.min(it.y, ledY) - 6} width={it.w + 8} height={it.h + 24} rx={3} />
    {it.type === "rj45" && <Rj45 it={it} led={text} />}
    {it.type === "coax" && <g className="round-socket"><circle className="sock" cx={cx} cy={it.y + it.h / 2} r={11} /><circle className="sock-in" cx={cx} cy={it.y + it.h / 2} r={6} /><circle className="contact" cx={cx} cy={it.y + it.h / 2} r={1.5} /></g>}
    {it.type === "antenna" && <g className="round-socket"><path className="sock" d={`M${it.x + 4} ${it.y + it.h}h${it.w - 8}v-5h${8 - it.w}z`} /><path className="sock-in" d={`M${cx - 2} ${it.y + it.h - 5}l1-19h2l1 19z`} /></g>}
    {it.type === "sfp" && <Sfp it={it} connected={p.status !== "notconnect" && p.status !== "disabled"} />}
    {it.type === "serial" && <Serial it={it} />}
    <circle className={`led ${p.led}${p.admin ? " admin" : ""}`} cx={cx} cy={ledY} r={2.4} />
    {!noNum && <text className="num" x={cx} y={numY}>{it.label}</text>}
    {noNum && <text className="num lbl" x={cx} y={it.type === "serial" || !it.numAt || it.numAt === "above" ? it.y - 12 : it.y + it.h + 15}>{it.label}</text>}
    {selected && <rect className="sel-ring" x={it.x - 3} y={it.y - 3} width={it.w + 6} height={it.h + 6} rx={3} />}
  </g>;
}

export default function FrontPanel({node, ports, selected, onSelect}) {
  const [hover, setHover] = useState(null);
  const L = layoutPanel(node, ports), model = MODELS[node.model];
  const [ix, iy, iw, ih] = L.inset, H = L.H, two = L.two;
  const phone = !!model.phone;   // an IP phone: two ports, the first toward the switch and the second for a PC
  const last = model.iot ? model.title.split(" ").pop() : "";   // a small device: what it is, short enough for the face ("Lamp", "Sensor")
  const title = phone ? "IP phone" : last ? last[0].toUpperCase() + last.slice(1) : node.model.length > 4 ? node.model.slice(0, 1) + node.model.slice(1).toLowerCase() : node.model;
  return <div className="fp-scroll"><div className="fp-wrap" style={{maxWidth: Math.round(L.W * 1.7), minWidth: L.W}}>   {/* minWidth: one SVG unit is at least one CSS px, so a 24-unit port is at least 24 px (the strip scrolls on a phone) */}
    <svg className={`fp fp-${L.kind}`} viewBox={`0 0 ${L.W} ${H + 8}`} role="group" aria-label={`${node.name} front panel: ${model.title}`}>
      <ellipse className="fp-shadow" cx={L.W / 2} cy={H + 5} rx={L.W / 2 - 8} ry={3} />
      {!L.nic && <><rect className="foot" x={30} y={H - 2} width={28} height={6} rx={2} /><rect className="foot" x={L.W - 58} y={H - 2} width={28} height={6} rx={2} /></>}
      <rect className="face" x={2} y={2} width={L.W - 4} height={H - 4} rx={L.nic ? 8 : 5} />
      <path className="face-hi" d={`M${L.nic ? 10 : 8} 4.5H${L.W - (L.nic ? 10 : 8)}`} />
      {L.ears && [0, 1].map(s => <g key={s} className="ear" transform={`translate(${s ? L.W - 18 : 2},2)`}>
        <rect x={0} y={0} width={16} height={H - 4} rx={3} />
        <circle className="screw" cx={8} cy={13} r={3} /><circle className="screw" cx={8} cy={H - 17} r={3} />
        <path className="screw-slot" d={`M5.5 13h5M5.5 ${H - 17}h5`} /></g>)}
      {!L.nic && <g className="badge">
        <text className="badge-title" x={24} y={33}>{node.kind === "modem" || node.kind === "cloud" ? model.title.split(" ")[0] : node.model}</text>
        <text className="badge-sub" x={24} y={44}>{shortKind(node)}</text>
        <text className="badge-sub dim" x={24} y={54}>{portsLine(ports)}</text>
        {L.kind !== "router" && two && <g className="vents">{[0, 1, 2].map(k => <path key={k} d={`M24 ${H - 44 + k * 6}h40`} />)}</g>}
        
        {L.kind !== "router" && L.kind !== "hub" && L.kind !== "modem" && L.kind !== "cloud" && <g className="console-port"><rect className="console-body" x={66} y={H - 24} width={24} height={14} rx={2} /><path className="sock" d={`M70 ${H - 21}h16v8h-16z`} /><text className="badge-sub tiny" x={78} y={H - 5}>CONSOLE</text></g>}
      </g>}
      <rect className="inset" x={ix} y={iy} width={iw} height={ih} rx={2.5} />
      {L.divider && L.divider.map((d, k) => <path key={k} className="divider" d={`M${d} ${iy + 4}v${ih - 8}`} />)}
      {L.wan && <text className="zone" x={L.wan[0] + 2} y={iy + ih - 5}>WAN</text>}
      {L.upBox && <><rect className="inset" x={L.upBox[0]} y={iy} width={L.upBox[2]} height={ih} rx={2.5} /></>}
      {L.nic && <><text className="badge-title" x={20} y={42}>{title}</text><text className="badge-sub" x={20} y={56}>{phone ? "Fa0 switch, Fa1 PC" : model.iot && node.wifi !== undefined ? "wireless radio" : "network card"}</text>
        <text className="badge-sub dim" x={20} y={68}>{ports[0] && !(model.iot && node.wifi !== undefined) ? (ports[0].speed === 1000 ? "1 Gbit/s" : "100 Mbit/s") : ""}</text></>}
      {L.console && <g className="console-port"><rect className="console-body" x={L.console[0]} y={L.console[1] + 2} width={26} height={17} rx={2} />
        <path className="sock" d={`M${L.console[0] + 4} ${L.console[1] + 6}h18v9h-18z`} /><text className="num" x={L.console[0] + 13} y={L.console[1] + 32}>CONSOLE</text></g>}
      {L.vents && <g className="vents-dark">{[0, 1, 2, 3].map(k => <path key={k} d={`M${L.vents[0] + 34} ${L.vents[1] + 8 + k * 5}h26`} />)}</g>}
      {L.items.map(it => <Port key={it.p.name} it={it} selected={selected === it.p.name} onSelect={onSelect} onHover={setHover} />)}
    </svg>
    {hover && <PortTip h={hover} W={L.W} H={H + 8} />}
  </div></div>;
}

/** "24 x Fa + 2 x SFP": what the front panel carries, for the badge. */
function portsLine(ports) {
  const n = (f) => ports.filter(f).length, parts = [];
  if (n(p => p.short.startsWith("Fa") && p.role !== "nic")) parts.push(`${n(p => p.short.startsWith("Fa"))} x Fa`);
  if (n(p => p.short.startsWith("Gi") && p.media === "copper" && p.role !== "nic")) parts.push(`${n(p => p.short.startsWith("Gi") && p.media === "copper")} x Gi`);
  if (n(p => p.media === "fiber")) parts.push(`${n(p => p.media === "fiber")} x SFP`);
  if (n(p => p.media === "serial")) parts.push(`${n(p => p.media === "serial")} x serial`);
  return parts.join(" + ");
}

function shortKind(node) {
  const m = MODELS[node.model];
  return m ? m.title.replace(/^\S+\s/, "") : "";
}

function PortTip({h, W, H}) {
  const {p} = h;
  return <div className={`fp-tip${h.below ? " below" : ""}`} role="tooltip" style={{left: `${Math.min(Math.max((h.x / W) * 100, 14), 86)}%`, top: `${(h.y / H) * 100}%`}}>
    <strong>{p.name}</strong>
    <span className={`st ${p.led}`}>{p.status}</span>
    <small>{p.media}{p.bitrate ? ` · ${p.bitrate >= 1e6 ? p.bitrate / 1e6 + " Mbit/s" : p.bitrate / 1000 + " kbit/s"} clock` : p.speed ? ` · ${p.speed >= 1000 ? p.speed / 1000 + " Gbit/s" : p.speed + " Mbit/s"}` : ""}</small>
    <small>{p.linkedTo ? `Plugged into ${p.linkedToShort}${p.cable && p.cable !== "auto" ? ` (${p.cable} cable)` : ""}` : "Nothing plugged in"}</small>
    {p.reason && p.linkedTo && <small className="why">{p.reason}</small>}
  </div>;
}

export {LED_TEXT};
