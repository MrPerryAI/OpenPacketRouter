// Which art each device gets on the map and how much of it is drawn. Plain data, apart from DeviceIcon.jsx, so that the
// automatic layout knows how big a device is.
import {DEVICES} from "../../engine/src/things.js";

export const SCALE = 0.94;   // 64 art units → about 60 px

/** viewBox size and the drawn part of the art (art units), so icons center on what you see, not on the empty margins. */
export const ART = {
  router: {vb: [64, 64], box: [3, 19, 61, 46]},
  switch: {vb: [64, 64], box: [3, 21, 61, 42]},
  l3switch: {vb: [64, 64], box: [3, 9, 61, 53]},
  pc: {vb: [64, 64], box: [3, 12, 61, 54]},
  laptop: {vb: [64, 64], box: [2, 10, 62, 56]},
  server: {vb: [64, 64], box: [13, 5, 51, 59]},
  wrt: {vb: [64, 64], box: [3, 10, 61, 56]},
  wlc: {vb: [64, 64], box: [4, 14, 60, 49]},
  ap: {vb: [64, 64], box: [4, 14, 60, 54]},
  cloud: {vb: [80, 64], box: [2, 6, 78, 56]},
  firewall: {vb: [64, 64], box: [5, 14, 59, 49]},
  phone: {vb: [64, 64], box: [5, 11, 59, 53]},
  lamp: {vb: [64, 64], box: [15, 8, 49, 59]},
  lock: {vb: [64, 64], box: [13, 8, 51, 57]},
  motion: {vb: [64, 64], box: [9, 22, 55, 58]},
  temperature: {vb: [64, 64], box: [14, 8, 50, 56]},
  camera: {vb: [64, 64], box: [8, 14, 58, 54]},
  plc: {vb: [64, 64], box: [6, 12, 58, 52]},
  hmi: {vb: [64, 64], box: [4, 10, 60, 54]},
  hub: {vb: [64, 64], box: [8, 23, 56, 46]},
  modem: {vb: [64, 64], box: [10, 16, 54, 48]},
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
