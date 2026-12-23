// CDP (teaching model: follows the publicly documented behaviour, not compared frame-for-frame with real equipment; engine/src/cdp.js).
//   cdp run / no cdp run            the whole device (a hardware-model device runs it from the start; a generic one only after `cdp run`)
//   cdp enable / no cdp enable      one interface
//   cdp timer N (5-254, default 60), cdp holdtime N (10-255, default 180)
//   show cdp, show cdp neighbors [detail], show cdp interface [IF], show cdp traffic, clear cdp table, clear cdp counters
import * as M from "./model.js";
import {dottedMac} from "./telephony.js";
import {models} from "./engine-modules.js";

const need = (cond, msg) => { if (!cond) throw new Error(msg); };
const running = ctx => M.services(ctx.model).cdp || null;
export const cdpRunning = m => !!M.services(m).cdp;
const cfg = ctx => { const c = running(ctx); need(c, "CDP is not running: use cdp run first"); return c; };
const physical = ctx => { need(ctx.s.iface && !/^(vlan\d+|Po\d+)$/.test(ctx.s.iface) && !/\.\d+$/.test(ctx.s.iface), "CDP runs on the physical interfaces: select one first"); return M.iface(ctx.model, ctx.s.iface); };
const TEXT_OFF = "CDP is not running (use \"cdp run\" in configuration mode)";
const short = models.shortName;
const CAPS = {router: "R", switch: "S", host: "H", phone: "P"};
const capCodes = caps => (caps || []).map(c => CAPS[c] ?? "?").join(" ");

export const CDP_HANDLERS = {
  "cdp.run": ctx => { const s = M.services(ctx.model); s.cdp ||= {}; },
  "cdp.no-run": ctx => { const s = M.services(ctx.model); if (M.services(ctx.model).hardware) s.cdp = false; else delete s.cdp; },
  "cdp.timer": (ctx, [n]) => { cfg(ctx).timer = +n; },
  "cdp.no-timer": ctx => { delete cfg(ctx).timer; },
  "cdp.holdtime": (ctx, [n]) => { cfg(ctx).holdtime = +n; },
  "cdp.no-holdtime": ctx => { delete cfg(ctx).holdtime; },
  "cdp.enable": ctx => { delete physical(ctx)["openpacketrouter:cdp-disabled"]; },
  "cdp.no-enable": ctx => { physical(ctx)["openpacketrouter:cdp-disabled"] = true; },
};

const pad = (s, n) => String(s ?? "").padEnd(n);
const table = (head, rows) => {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map(r => String(r[i] ?? "").length)) + 2);
  return [head.map((h, i) => pad(h, w[i])).join("").trimEnd(), ...rows.map(r => r.map((c, i) => pad(c, w[i])).join("").trimEnd())].join("\n");
};

/** The call state of a phone in one or two lines: what it is doing, and how the last call sounded. */
export function phoneSummary(p) {
  const c = p.call, l = p.lastCall, out = [];
  out.push(!c ? "No call" : c.state === "calling" ? `Calling ${c.number}` : c.state === "ringing" ? `Ringing: call from ${c.number}` : `Connected to ${c.number}, ${c.seconds} s, ${c.received} voice packets received`);
  if (l) {
    out.push(`Last call: ${l.number}, ${l.reason} after ${l.seconds} s`);
    if (l.expected !== undefined) out.push(`  Voice received ${l.received} of ${l.expected} packets, loss ${l.lossPercent} %, delay ${l.delayMs === null ? "-" : `${l.delayMs} ms`}, jitter ${l.jitterMs === null ? "-" : `${l.jitterMs} ms`}${l.silentSeconds ? `, silent for the last ${l.silentSeconds} s` : ""}`);
  }
  return out.join("\n");
}

export const CDP_SHOWS = {
  "show.cdp": ctx => {
    const c = running(ctx), live = ctx.state().cdp;
    if (!c) return {json: {enabled: false}, text: TEXT_OFF};
    const json = {enabled: true, timer: c.timer ?? 60, holdtime: c.holdtime ?? 180, neighbors: live?.neighbors.length ?? 0};
    return {json, text: ["Global CDP information (teaching model):", `  Sending CDP packets every ${json.timer} seconds`, `  Sending a holdtime value of ${json.holdtime} seconds`, "  Sending CDPv2 advertisements is enabled",
      `  ${json.neighbors} neighbor${json.neighbors === 1 ? "" : "s"} in the table`].join("\n")};
  },
  "show.cdp-neighbors": (ctx, args, mode) => {
    if (!running(ctx)) return {json: [], text: TEXT_OFF};
    const rows = ctx.state().cdp?.neighbors || [];
    if (mode === "detail") {
      const text = rows.map(r => ["-------------------------", `Device ID: ${r.deviceId}`, `Entry address: ${r.address ?? "none"}`, `Platform: ${r.platform ?? "unknown"}, Capabilities: ${(r.caps || []).map(c => c[0].toUpperCase() + c.slice(1)).join(" ")}`,
        `Interface: ${short(r.iface)}, Port ID (outgoing port): ${r.portId}`, `Holdtime: ${r.remaining} seconds`, "Version:", r.version ?? "", "advertisement version: 2",
        ...(r.nativeVlan != null ? [`Native VLAN: ${r.nativeVlan}`] : []), ...(r.voiceVlan != null ? [`Voice VLAN: ${r.voiceVlan}`] : []), ...(r.duplex ? [`Duplex: ${r.duplex}`] : [])].join("\n")).join("\n");
      return {json: rows, text: text || "No neighbors heard"};
    }
    return {json: rows, text: rows.length ? ["Capability codes: R = router, S = switch, H = host, P = phone", table(["Device ID", "Local interface", "Holdtime", "Capability", "Platform", "Port ID"],
      rows.map(r => [r.deviceId, short(r.iface), r.remaining, capCodes(r.caps), r.platform ?? "", r.portId]))].join("\n") : "No neighbors heard"};
  },
  /** `show phone`: an IP phone's own state (engine/src/phone.js; teaching model). */
  "show.phone": ctx => {
    const p = ctx.state().phone;
    if (!p) return {json: null, text: "This device is not an IP phone"};
    const lines = ["IP phone (teaching model)", `  State: ${p.state}`, `  MAC address: ${dottedMac(p.mac)}`, ...(p.callManager ? [`  Call manager: ${p.callManager}`, `  ${p.registration}`] : [`  Calls: not available. ${p.registration}`]),
      `  Voice VLAN: ${p.voiceVlan === null ? "none learned (untagged)" : `${p.voiceVlan} (learned from CDP, frames tagged)`}`,
      `  IPv4 address: ${p.ip ? `${p.ip}/${p.prefix} (DHCP)` : "none yet"}`,
      `  Switch: ${p.switch ? `${p.switch}, port ${p.switchPort}` : "not heard (no CDP)"}`,
      `  Ports: ${short(p.uplink)} to the switch, ${short(p.pcPort)} to the PC (passes the PC's traffic through untagged)`];
    if (p.registered || p.call || p.lastCall) lines.push(phoneSummary(p));
    return {json: p, text: lines.join("\n")};
  },
  "show.cdp-interface": (ctx, [port]) => {
    const c = running(ctx), live = ctx.state().cdp;
    if (!c) return {json: [], text: TEXT_OFF};
    const rows = (live?.interfaces || []).filter(i => i.enabled && (!port || i.iface === port)).map(i => ({interface: i.iface, up: i.up, timer: c.timer ?? 60, holdtime: c.holdtime ?? 180}));
    return {json: rows, text: rows.length ? rows.map(r => [`${short(r.interface)} is ${r.up ? "up" : "down"}`, "  Encapsulation ARPA", `  Sending CDP packets every ${r.timer} seconds`, `  Holdtime is ${r.holdtime} seconds`].join("\n")).join("\n") :
      port ? `CDP is not running on ${port} (no cable, or no cdp enable)` : "No interface is running CDP (a cable is needed, and cdp enable)"};
  },
  "show.cdp-traffic": ctx => {
    const live = ctx.state().cdp; if (!running(ctx) || !live) return {json: null, text: TEXT_OFF};
    const k = live.counters;
    return {json: k, text: ["CDP counters:", `  Total packets output: ${k.out}, input: ${k.in}`, `  Invalid packets: ${k.invalid}`, `  CDP version 2 advertisements output: ${k.out}, input: ${k.in}`].join("\n")};
  },
};
