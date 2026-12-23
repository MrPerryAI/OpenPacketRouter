// One device on the map: the inline SVG from assets/icons/, so the CSS variables (--opr-body, --opr-line, --opr-face, --opr-port,
// --opr-up) and the .led / .port classes can recolor it. The caller supplies the <g> (position, class, events).
import router from "../assets/icons/router.svg?raw";
import switchSvg from "../assets/icons/switch.svg?raw";
import l3switch from "../assets/icons/l3switch.svg?raw";
import pc from "../assets/icons/pc.svg?raw";
import laptop from "../assets/icons/laptop.svg?raw";
import server from "../assets/icons/server.svg?raw";
import wlc from "../assets/icons/wlc.svg?raw";
import ap from "../assets/icons/ap.svg?raw";
import wrt from "../assets/icons/wrt.svg?raw";
import cloud from "../assets/icons/cloud.svg?raw";
import firewall from "../assets/icons/firewall.svg?raw";
import hub from "../assets/icons/hub.svg?raw";
import phone from "../assets/icons/phone.svg?raw";
import modem from "../assets/icons/modem.svg?raw";
import lamp from "../assets/icons/lamp.svg?raw";
import lock from "../assets/icons/lock.svg?raw";
import motion from "../assets/icons/motion.svg?raw";
import temperature from "../assets/icons/temperature.svg?raw";
import camera from "../assets/icons/camera.svg?raw";
import plc from "../assets/icons/plc.svg?raw";
import hmi from "../assets/icons/hmi.svg?raw";
import {DEVICES} from "../../../engine/src/things.js";

const inner = raw => raw.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
const SCALE = 0.94;   // 64 art units → about 60 px

/** viewBox size and the drawn part of the art (art units), so icons center on what you see, not on the empty margins. */
const ART = {
  router: {svg: router, vb: [64, 64], box: [3, 19, 61, 46]},
  switch: {svg: switchSvg, vb: [64, 64], box: [3, 21, 61, 42]},
  l3switch: {svg: l3switch, vb: [64, 64], box: [3, 9, 61, 53]},
  pc: {svg: pc, vb: [64, 64], box: [3, 12, 61, 54]},
  laptop: {svg: laptop, vb: [64, 64], box: [2, 10, 62, 56]},
  server: {svg: server, vb: [64, 64], box: [13, 5, 51, 59]},
  wrt: {svg: wrt, vb: [64, 64], box: [3, 10, 61, 56]},
  wlc: {svg: wlc, vb: [64, 64], box: [4, 14, 60, 49]},
  ap: {svg: ap, vb: [64, 64], box: [4, 14, 60, 54]},
  cloud: {svg: cloud, vb: [80, 64], box: [2, 6, 78, 56]},
  firewall: {svg: firewall, vb: [64, 64], box: [5, 14, 59, 49]},
  phone: {svg: phone, vb: [64, 64], box: [5, 11, 59, 53]},
  lamp: {svg: lamp, vb: [64, 64], box: [15, 8, 49, 59]},
  lock: {svg: lock, vb: [64, 64], box: [13, 8, 51, 57]},
  motion: {svg: motion, vb: [64, 64], box: [9, 22, 55, 58]},
  temperature: {svg: temperature, vb: [64, 64], box: [14, 8, 50, 56]},
  camera: {svg: camera, vb: [64, 64], box: [8, 14, 58, 54]},
  plc: {svg: plc, vb: [64, 64], box: [6, 12, 58, 52]},
  hmi: {svg: hmi, vb: [64, 64], box: [4, 10, 60, 54]},
  hub: {svg: hub, vb: [64, 64], box: [8, 23, 56, 46]},
  modem: {svg: modem, vb: [64, 64], box: [10, 16, 54, 48]},
};

/** Which art a spec node gets: host → pc (laptop when its name or description says so), a switch with its own addresses or routes → l3switch. */
export function iconKind(n) {
  if (!n) return "pc";
  const k = typeof n === "string" ? n : n.kind;
  if (typeof n === "object" && (n.model === "FW" || n.firewall)) return "firewall";
  if (typeof n === "object" && ["L3-24", "L3-24-PoE"].includes(n.model)) return "l3switch";   // hardware models (engine/src/models.js) pick their own art
  if (typeof n === "object" && ["LAPTOP", "WLAPTOP"].includes(n.model)) return "laptop";
  if (typeof n === "object" && n.model === "IP-PHONE") return "phone";
  if (typeof n === "object" && DEVICES[n.model]) return DEVICES[n.model].type;
  if (typeof n === "object" && n.model === "WLC") return "wlc";
  if (typeof n === "object" && (["AP", "LAP"].includes(n.model) || n.wlan)) return "ap";
  if (typeof n === "object" && n.kind === "router" && /^Home router: router part/.test(n.about || "")) return "wrt";
  if (k === "switch") return typeof n === "object" && ((n.ifaces && Object.keys(n.ifaces).length >= 2) || (n.routes && n.routes.length)) ? "l3switch" : "switch";
  if (k === "host") return typeof n === "object" && /laptop/i.test(`${n.name} ${n.about || ""}`) ? "laptop" : "pc";
  return ART[k] ? k : "pc";
}

/** Half width and half height of the drawn icon, in map units: where a cable meets the device and where tags and labels sit. */
export function iconHalf(n) {
  const a = ART[iconKind(n)], [x0, y0, x1, y1] = a.box;
  return [Math.round((x1 - x0) / 2 * SCALE), Math.round((y1 - y0) / 2 * SCALE)];
}

export default function DeviceIcon({node, kind}) {
  const k = iconKind(node || kind), a = ART[k], [x0, y0, x1, y1] = a.box;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, w = a.vb[0] * SCALE, h = a.vb[1] * SCALE;
  return <g className={`icon icon-${k}`}>
    <ellipse className="icon-shadow" cx={0} cy={((y1 - y0) / 2) * SCALE + 1} rx={((x1 - x0) / 2) * SCALE * .8} ry={3} />
    <g className="lift">
      <svg className="device-icon" data-icon={k} x={-cx * SCALE} y={-cy * SCALE} width={w} height={h} viewBox={`0 0 ${a.vb[0]} ${a.vb[1]}`}
        aria-hidden="true" dangerouslySetInnerHTML={{__html: inner(a.svg)}} />
    </g>
  </g>;
}
