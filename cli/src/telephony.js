// The call manager's commands on a router (engine/src/telephony.js; teaching model) and `show ephone`.
//   telephony-service: max-ephones N, max-dn N, ip source-address A [port 2000], auto-reg-ephone
//   ephone-dn N: number N            ephone N: mac-address H.H.H, button 1:N
import * as M from "./model.js";

const need = (cond, msg) => { if (!cond) throw new Error(msg); };
const current = ctx => M.services(ctx.model).telephony;
const service = ctx => { const t = current(ctx); need(t, "Start with telephony-service"); return t; };
const line = ctx => { need(ctx.s.ephoneDn, "No ephone-dn selected"); return ctx.s.ephoneDn; };
const phone = ctx => { need(ctx.s.ephone, "No ephone selected"); return (service(ctx).phones ||= {})[ctx.s.ephone] ||= {}; };
const prune = (object, key) => { if (object[key] && !Object.keys(object[key]).length) delete object[key]; };
const highest = o => Math.max(0, ...Object.keys(o || {}).map(Number));

export const TELEPHONY_HANDLERS = {
  "telephony.enter": ctx => { M.services(ctx.model).telephony ||= {}; },
  "telephony.remove": ctx => { delete M.services(ctx.model).telephony; },
  "telephony.max-ephones": (ctx, [n]) => { const t = service(ctx), top = highest(t.phones); need(+n >= top, `Remove ephone ${top} first`); t.maxEphones = +n; },
  "telephony.no-max-ephones": ctx => { const t = service(ctx); need(!highest(t.phones), "Remove the ephones first"); delete t.maxEphones; },
  "telephony.max-dn": (ctx, [n]) => { const t = service(ctx), top = highest(t.lines); need(+n >= top, `Remove ephone-dn ${top} first`); t.maxDn = +n; },
  "telephony.no-max-dn": ctx => { const t = service(ctx); need(!highest(t.lines), "Remove the ephone-dns first"); delete t.maxDn; },
  "telephony.source": (ctx, [address, port = "2000"]) => { need(+port === 2000, "Phones here connect to port 2000 only"); service(ctx).sourceAddress = address; },
  "telephony.no-source": ctx => { delete service(ctx).sourceAddress; },
  "telephony.auto-reg": ctx => { delete service(ctx).autoReg; },
  "telephony.no-auto-reg": ctx => { service(ctx).autoReg = false; },
  "telephony.dn": (ctx, [tag]) => {
    const t = service(ctx);
    need(+tag <= (t.maxDn ?? 0), `ephone-dn ${tag} is above max-dn (${t.maxDn ?? 0}): raise max-dn in telephony-service`);
    (t.lines ||= {})[+tag] ||= ""; ctx.s.ephoneDn = String(+tag);
  },
  "telephony.no-dn": (ctx, [tag]) => { const t = service(ctx); need(t.lines && +tag in t.lines, `There is no ephone-dn ${tag}`); delete t.lines[+tag]; prune(t, "lines"); },
  "telephony.dual-line": () => { throw new Error("Only single-line numbers are built: leave out dual-line"); },
  "telephony.number": (ctx, [number]) => {
    const t = service(ctx), tag = line(ctx), other = Object.entries(t.lines || {}).find(([k, v]) => v === number && k !== tag);
    need(!other, `${number} is already the number of ephone-dn ${other?.[0]}`);
    (t.lines ||= {})[tag] = number;
  },
  "telephony.no-number": ctx => { (service(ctx).lines ||= {})[line(ctx)] = ""; },
  "telephony.ephone": (ctx, [tag]) => {
    const t = service(ctx);
    need(+tag <= (t.maxEphones ?? 0), `ephone ${tag} is above max-ephones (${t.maxEphones ?? 0}): raise max-ephones in telephony-service`);
    ctx.s.ephone = String(+tag); phone(ctx);
  },
  "telephony.no-ephone": (ctx, [tag]) => { const t = service(ctx); need(t.phones?.[+tag], `There is no ephone ${tag}`); delete t.phones[+tag]; prune(t, "phones"); },
  "telephony.mac": (ctx, [mac]) => {
    const t = service(ctx), other = Object.entries(t.phones || {}).find(([k, v]) => v.mac === mac && k !== ctx.s.ephone);
    need(!other, `ephone ${other?.[0]} already has this MAC address`);
    phone(ctx).mac = mac;
  },
  "telephony.no-mac": ctx => { delete phone(ctx).mac; },
  "telephony.button": (ctx, [text]) => {
    const m = /^(\d+):(\d+)$/.exec(text);
    need(m && m[1] === "1", "Only one line per phone is built: use button 1:N, where N is an ephone-dn");
    const t = service(ctx), tag = +m[2];
    need(t.lines && tag in t.lines, `Create ephone-dn ${tag} first`);
    const other = Object.entries(t.phones || {}).find(([k, v]) => v.buttons?.[1] === tag && k !== ctx.s.ephone);
    need(!other, `ephone-dn ${tag} is on ephone ${other?.[0]}: shared lines are not built`);
    phone(ctx).buttons = {1: tag};
  },
  "telephony.no-button": ctx => { delete phone(ctx).buttons; },
};

export const dottedMac = mac => mac ? mac.replace(/:/g, "").match(/.{4}/g).join(".") : "not set";

export function telephonyLines(model) {
  const t = M.services(model).telephony;
  if (!t) return [];
  const out = ["telephony-service"];
  if (t.autoReg === false) out.push(" no auto-reg-ephone");
  if (t.maxEphones !== undefined) out.push(` max-ephones ${t.maxEphones}`);
  if (t.maxDn !== undefined) out.push(` max-dn ${t.maxDn}`);
  if (t.sourceAddress !== undefined) out.push(` ip source-address ${t.sourceAddress} port 2000`);
  out.push("!");
  for (const [tag, number] of Object.entries(t.lines || {})) out.push(`ephone-dn ${tag}`, ...(number ? [` number ${number}`] : []), "!");
  for (const [tag, p] of Object.entries(t.phones || {})) out.push(`ephone ${tag}`, ...(p.mac ? [` mac-address ${dottedMac(p.mac)}`] : []), ...(p.buttons?.[1] ? [` button 1:${p.buttons[1]}`] : []), "!");
  return out;
}

export const TELEPHONY_SHOWS = {
  "show.ephone": (ctx, args, only) => {
    const s = ctx.state().telephony;
    if (!s) return {json: null, text: "telephony-service is not configured"};
    const phones = only === "registered" ? s.phones.filter(p => p.registered) : s.phones;
    const head = !s.sourceAddress ? "Phones cannot register: ip source-address is not set"
      : !s.listening ? `Phones cannot register: ${s.sourceAddress} is not a working address of this router`
        : !s.maxEphones ? "Phones cannot register: max-ephones is not set" : `Call manager at ${s.sourceAddress} port ${s.port}`;
    const rows = phones.map(p => [`${p.tag === null ? "No ephone entry" : `ephone ${p.tag}`}  ${dottedMac(p.mac)}  ${p.registered ? "registered" : "not registered"}`,
      `  Line: ${p.number ?? "none"}${p.registered ? `  Name: ${p.name}  Address: ${p.ip}  Call: ${p.state}` : ""}`].join("\n"));
    return {json: phones, text: [head, ...(rows.length ? rows : [only === "registered" ? "No phone is registered" : "No ephones"])].join("\n")};
  },
};
