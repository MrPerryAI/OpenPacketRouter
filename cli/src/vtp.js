// VTP at the console: the commands, the show output, the lines of the running configuration and the rules a VTP mode puts on the VLAN
// commands. The protocol is engine/src/vtp.js (a teaching model). The settings live in the model's services as `vtp`
// ({mode, domain, password, version, revision, updater}), the same shape as the spec key.
import * as M from "./model.js";

const need = (cond, msg) => { if (!cond) throw new Error(msg); };
export const vtpOf = m => M.services(m).vtp;
const modeOf = v => v.mode ?? "server";
const shares = v => !!v && (modeOf(v) === "server" || modeOf(v) === "client");
export const isVtpClient = m => !!vtpOf(m) && modeOf(vtpOf(m)) === "client";
/** Server and client hold only VLANs up to 1005. */
export const noExtended = m => shares(vtpOf(m));
export const CLIENT_REFUSES = "This switch is a VTP client: its VLANs come from the server. Change them there, or set vtp mode server or transparent here";

const shared = m => JSON.stringify(Object.entries(M.vlans(m)).filter(([id]) => +id > 1 && +id < 1002).map(([id, v]) => [+id, v.config?.name ?? `VLAN${id.padStart(4, "0")}`, v.config?.status === "SUSPENDED"]));
/** A server with a domain counts each change to the shared VLANs, and signs it with its first VLAN interface address. */
function bump(m) {
  const v = vtpOf(m);
  v.revision = (v.revision ?? 0) + 1;
  const svi = Object.keys(M.interfaces(m)).filter(n => /^vlan\d+$/.test(n)).sort((a, b) => a.slice(4) - b.slice(4)).flatMap(n => M.addressesOf(M.interfaces(m)[n]))[0];
  if (svi) v.updater = svi.ip; else delete v.updater;
}
const counts = m => { const v = vtpOf(m); return !!v?.domain && modeOf(v) === "server"; };
/** Run a command that may change the VLAN database. */
export const countingChanges = handler => (ctx, ...args) => {
  const before = shared(ctx.model), result = handler(ctx, ...args);
  if (counts(ctx.model) && shared(ctx.model) !== before) bump(ctx.model);
  return result;
};

/** `makeExplicit` comes from vlans.js, which wraps its handlers with the function above. */
export function vtpHandlers(makeExplicit) {
  const reset = v => { delete v.revision; delete v.updater; };
  const settings = ctx => M.services(ctx.model).vtp ||= {mode: "server"};
  /** With nothing but the default left, the switch has no VTP setting again. */
  const tidy = ctx => { const v = vtpOf(ctx.model); if (v && modeOf(v) === "server" && !v.domain && !v.password && !v.version) delete M.services(ctx.model).vtp; };
  const fits = (m, mode) => {
    const extended = Object.keys(M.vlans(m)).map(Number).filter(id => id > 1005);
    need(!extended.length || mode === "transparent" || mode === "off", `VLAN ${extended.join(", ")} is above 1005, which VTP ${mode} mode cannot hold: delete it first (no vlan ${extended.join(",")})`);
  };
  return {
    "vtp.mode": (ctx, args, mode) => {
      fits(ctx.model, mode);
      const v = settings(ctx);
      v.mode = mode;
      if (mode === "server" || mode === "client") makeExplicit(ctx.model); else reset(v);
    },
    "vtp.no-mode": ctx => { const v = vtpOf(ctx.model); if (!v) return; fits(ctx.model, "server"); v.mode = "server"; tidy(ctx); },
    "vtp.domain": (ctx, [name]) => {
      need(name.length <= 32, "A VTP domain name is at most 32 characters");
      const v = settings(ctx);
      if (v.domain === name) return;
      fits(ctx.model, modeOf(v));
      v.domain = name; reset(v);
      if (shares(v)) makeExplicit(ctx.model);
    },
    "vtp.no-domain": ctx => { const v = vtpOf(ctx.model); if (!v) return; delete v.domain; reset(v); tidy(ctx); },
    "vtp.password": (ctx, [password]) => {
      need(password.length <= 32, "A VTP password is at most 32 characters");
      const v = settings(ctx);
      fits(ctx.model, modeOf(v));
      v.password = password;
      if (shares(v)) makeExplicit(ctx.model);
    },
    "vtp.no-password": ctx => { const v = vtpOf(ctx.model); if (v) { delete v.password; tidy(ctx); } },
    "vtp.version": (ctx, [version]) => {
      need(+version !== 3, "VTP version 3 is not simulated: use version 1 or 2");
      const v = settings(ctx), was = v.version ?? 1;
      fits(ctx.model, modeOf(v));
      v.version = +version;
      if (shares(v)) makeExplicit(ctx.model);
      if (was !== +version && counts(ctx.model)) bump(ctx.model);
    },
    "vtp.no-version": ctx => {
      const v = vtpOf(ctx.model);
      if (!v) return;
      const was = v.version ?? 1;
      delete v.version;
      if (was !== 1 && counts(ctx.model)) bump(ctx.model);
      tidy(ctx);
    },
  };
}

/** The global lines of the running configuration, before the VLANs: a paste has to be in the right mode before it makes VLANs.
 *  The revision and what was learned about VLANs are not commands. */
export function vtpLines(model) {
  const v = vtpOf(model);
  if (!v) return [];
  return [`vtp mode ${modeOf(v)}`, ...(v.version ? [`vtp version ${v.version}`] : []), ...(v.password ? [`vtp password ${v.password}`] : []), "!"];
}
/** The domain comes after the VLANs: setting it puts the revision back to 0, so a paste does not count each VLAN it makes. */
export function vtpDomainLines(model) {
  const domain = vtpOf(model)?.domain;
  return domain ? [`vtp domain ${domain}`, "!"] : [];
}

const NOT_SET = "VTP is not set up on this switch: it sends no VTP messages, reads none and passes none on. Its VLANs are its own.\nTo take part: vtp mode server (or client), and vtp domain NAME.";
const rows = list => list.map(([label, value]) => `${label.padEnd(34)}: ${value}`).join("\n");

export const VTP_SHOWS = {
  "show.vtp-status": ctx => {
    const v = vtpOf(ctx.model), vlans = new Set([1, 1002, 1003, 1004, 1005, ...Object.keys(M.vlans(ctx.model)).map(Number)]).size;
    if (!v) return {json: {configured: false, vlans}, text: NOT_SET};
    const live = ctx.state().vtp;
    const json = {configured: true, mode: modeOf(v), domain: v.domain ?? "", version: v.version ?? 1, revision: v.revision ?? 0, vlans, pruning: false,
      lastChangedBy: v.updater ?? "0.0.0.0", digest: live?.digest ?? null};
    const text = rows([["Mode", json.mode], ["Domain", json.domain || "(none yet: takes the first one it hears)"], ["Version", json.version], ["Revision", json.revision],
      ["VLANs on this switch", vlans], ["Pruning", "not simulated"], ["Last change made by", json.lastChangedBy], ["Digest (teaching model)", json.digest ?? "-"]]);
    return {json, text: shares(v) && !json.domain ? `${text}\nWith no domain name this switch sends no VLAN messages.` : text};
  },
  "show.vtp-counters": ctx => {
    if (!vtpOf(ctx.model)) return {json: {configured: false}, text: NOT_SET};
    const c = ctx.state().vtp?.counters ?? {};
    const list = [["Summaries received", c.summaryReceived], ["Summaries sent", c.summarySent], ["VLAN lists received", c.subsetReceived], ["VLAN lists sent", c.subsetSent],
      ["Requests received", c.requestReceived], ["Requests sent", c.requestSent], ["Messages passed on", c.relayed], ["Ignored, another domain", c.otherDomain],
      ["Refused, wrong password", c.digestErrors], ["Same revision, other VLANs", c.sameRevision]].map(([k, n]) => [k, n ?? 0]);
    return {json: c, text: rows(list)};
  },
  "show.vtp-password": ctx => {
    const password = vtpOf(ctx.model)?.password ?? null;
    return {json: {password}, text: password ? `VTP password: ${password}` : "No VTP password is set"};
  },
};
