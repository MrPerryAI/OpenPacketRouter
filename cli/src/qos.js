// Quality of service on the command line: class-map, policy-map and service-policy, the lines of the running configuration and the
// show commands. Class and policy maps are kept as services.qos (the spec's `qos` key), the policy of a port on the interface.
// The behaviour is the engine's (engine/src/qos.js).
import {qos as engine} from "./engine-modules.js";
import * as M from "./model.js";

const KEY = "openpacketrouter:qos";
const DEFAULT = engine.CLASS_DEFAULT;
const need = (ok, message) => { if (!ok) throw new Error(message); };
const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
const clone = o => JSON.parse(JSON.stringify(o));

const maps = model => M.services(model).qos ||= {};
const classMaps = model => M.services(model).qos?.classMaps || {};
const policyMaps = model => M.services(model).qos?.policyMaps || {};
/** Drop what is empty, so that a configuration with everything removed is the same as one that never had it. */
function tidy(model) {
  const q = M.services(model).qos;
  if (!q) return;
  for (const k of ["classMaps", "policyMaps"]) if (q[k] && !Object.keys(q[k]).length) delete q[k];
  if (!Object.keys(q).length) delete M.services(model).qos;
}

/** [[port, direction, policy name]] */
const bindings = model => Object.entries(M.interfaces(model)).flatMap(([port, ifc]) => Object.entries(ifc[KEY] || {}).map(([dir, name]) => [port, dir, name]));
const wayWord = dir => dir === "in" ? "input" : "output";

// ---------------------------------------------------------------- DSCP values

const BY_VALUE = Object.fromEntries(Object.entries(engine.DSCP_NAMES).map(([name, value]) => [value, name]));
export const dscpText = v => BY_VALUE[v] ?? String(v);
export function dscpValue(word) {
  const w = String(word).toLowerCase();
  if (own(engine.DSCP_NAMES, w)) return engine.DSCP_NAMES[w];
  return /^\d+$/.test(w) && +w <= 63 ? +w : null;
}
const dscp = word => { const v = dscpValue(word); need(v !== null, `${word} is not a DSCP value: give a number from 0 to 63, or a name such as ef, cs3 or af31.`); return v; };

// ---------------------------------------------------------------- line capacity

/** The speed a port sends at, in kbit/s: of the running line, else of what is typed on the port, else by its name. */
function lineKbit(ctx, model, port, {typed = false} = {}) {
  const running = !typed && ctx.lineRate?.(port);
  if (running) return running / 1000;
  const ifc = M.iface(model, port, false);
  if (ifc?.["openpacketrouter:clock-rate"] !== undefined) return ifc["openpacketrouter:clock-rate"] / 1000;
  if (ifc?.["openpacketrouter:bandwidth"] !== undefined) return ifc["openpacketrouter:bandwidth"];
  return /^serial/i.test(port) ? 1544 : /^fast/i.test(port) ? 100000 : 1000000;
}
const asked = policy => (policy.classes || []).reduce((sum, c) => sum + (c.priority ?? 0) + (c.bandwidth ?? 0), 0);
const queuing = policy => (policy.classes || []).some(c => c.priority !== undefined || c.bandwidth !== undefined);

/** Can policy `name` be on `port` in direction `dir`? */
function fits(ctx, name, port, dir) {
  const policy = policyMaps(ctx.model)[name];
  if (dir === "in") return need(!queuing(policy), `Policy map ${name} has priority or bandwidth, which work only on the way out: use it with service-policy output.`);
  const total = asked(policy), line = lineKbit(ctx, ctx.model, port);
  if (total <= line) return;
  const short = tooMuch(name, total, port, `sends ${line} kbit/s`);
  // A configuration being loaded is taken as written (the line it meets may not be the one it was made for).
  need(ctx.fromFile, short);
  return {out: short};
}
const tooMuch = (name, total, port, sends) => `Policy map ${name} asks for ${total} kbit/s of priority and bandwidth, but ${port} ${sends}.`;

/** After `clock rate` or `bandwidth` changed: a policy that the port can no longer carry is taken off it, so that the running
 *  configuration can always be typed back in. (The documented real behaviour is for attaching a policy and for changing one; what a
 *  router does when its speed is lowered under one is not sourced: a teaching model.) */
export function speedChanged(ctx, {clock = false} = {}) {
  const port = ctx.s.iface, ifc = M.iface(ctx.model, port, false), name = ifc?.[KEY]?.out, policy = name !== undefined && policyMaps(ctx.model)[name];
  if (!policy) return;
  const total = asked(policy), line = lineKbit(ctx, ctx.model, port, {typed: clock});   // the running speed is still the old clock rate
  if (total <= line) return;
  delete ifc[KEY].out;
  if (!Object.keys(ifc[KEY]).length) delete ifc[KEY];
  return {out: `${tooMuch(name, total, port, `now sends ${line} kbit/s`)} The policy was taken off the port.`};
}

// ---------------------------------------------------------------- editing

const classMap = ctx => { const c = classMaps(ctx.model)[ctx.s.cmap]; need(c, "This class map no longer exists (class-map NAME)."); return c; };
const policy = ctx => { const p = policyMaps(ctx.model)[ctx.s.pmap]; need(p, "This policy map no longer exists (policy-map NAME)."); return p; };
const classEntry = ctx => { const c = policy(ctx).classes.find(x => x.name === ctx.s.pclass); need(c, "This class is no longer in the policy map (class NAME)."); return c; };

const addRule = (ctx, rule) => { const c = classMap(ctx), text = JSON.stringify(rule); if (!c.rules.some(r => JSON.stringify(r) === text)) c.rules.push(rule); };
function removeRule(ctx, rule) {
  const c = classMap(ctx), at = c.rules.findIndex(r => JSON.stringify(r) === JSON.stringify(rule));
  need(at >= 0, "No match line like that in this class map.");
  c.rules.splice(at, 1);
}
const dscpRule = words => ({dscp: words.trim().split(/\s+/).map(dscp)});
function protocolRule(word) {
  const name = word.toLowerCase();
  need(engine.MATCH_PROTOCOLS.includes(name), `match protocol ${word} is not supported: this simulator tells apart ${engine.MATCH_PROTOCOLS.join(", ")}.`);
  return {protocol: name};
}

/** Change priority or bandwidth, then look at every port the policy leaves by. */
function reserve(ctx, key, value) {
  const c = classEntry(ctx), other = key === "priority" ? "bandwidth" : "priority";
  if (value === undefined) { delete c[key]; return; }
  need(!(key === "priority" && c.name === DEFAULT), "class-default cannot be a priority class.");
  need(c[other] === undefined, `Class ${c.name} already has ${other}: a class takes priority or bandwidth, not both (no ${other} first).`);
  need(+value >= 1 && +value <= 10000000, `${key} takes a rate from 1 to 10000000 kbit/s.`);
  c[key] = +value;
  const notes = bindings(ctx.model).filter(b => b[2] === ctx.s.pmap).map(([port, dir, name]) => fits(ctx, name, port, dir)?.out).filter(Boolean);
  if (notes.length) return {out: notes.join("\n")};
}

function police(ctx, [text]) {
  const words = text.trim().split(/\s+/);
  if (words[0]?.toLowerCase() === "cir") words.shift();
  const rate = words.shift(), burst = /^\d+$/.test(words[0] || "") ? words.shift() : undefined;
  const actions = words.join(" ").toLowerCase();
  need(/^\d+$/.test(rate || "") && +rate >= 8000 && +rate <= 10000000000, "police takes a rate in bit/s, at least 8000, then an optional burst in bytes.");
  need(burst === undefined || (+burst >= 1000 && +burst <= 512000000), "A police burst is 1000 to 512000000 bytes.");
  need(!actions || actions === "conform-action transmit exceed-action drop", "police here always sends what is within the rate and drops the rest (conform-action transmit exceed-action drop).");
  classEntry(ctx).police = {rate: +rate, ...(burst !== undefined ? {burst: +burst} : {})};
}

export const QOS_HANDLERS = {
  "qos.class-map": (ctx, [name], match = "all") => {
    need(name !== DEFAULT, "class-default is built in: every policy map has it already.");
    const all = (maps(ctx.model).classMaps ||= {});
    if (!own(all, name)) all[name] = {match, rules: []};
    else all[name].match = match;
    ctx.s.cmap = name;
  },
  "qos.no-class-map": (ctx, [name]) => {
    if (!own(classMaps(ctx.model), name)) return;
    const user = Object.entries(policyMaps(ctx.model)).find(([, p]) => p.classes.some(c => c.name === name));
    need(!user, `Class map ${name} is used by policy map ${user?.[0]}: take it out there first (policy-map ${user?.[0]}, then no class ${name}).`);
    delete classMaps(ctx.model)[name]; tidy(ctx.model);
  },
  "qos.match-list": (ctx, [name]) => addRule(ctx, {acl: name}),
  "qos.no-match-list": (ctx, [name]) => removeRule(ctx, {acl: name}),
  "qos.match-dscp": (ctx, [words]) => addRule(ctx, dscpRule(words)),
  "qos.no-match-dscp": (ctx, [words]) => removeRule(ctx, dscpRule(words)),
  "qos.match-protocol": (ctx, [name]) => addRule(ctx, protocolRule(name)),
  "qos.no-match-protocol": (ctx, [name]) => removeRule(ctx, protocolRule(name)),

  "qos.policy-map": (ctx, [name]) => {
    const all = (maps(ctx.model).policyMaps ||= {});
    if (!own(all, name)) all[name] = {classes: []};
    ctx.s.pmap = name;
  },
  "qos.no-policy-map": (ctx, [name]) => {
    if (!own(policyMaps(ctx.model), name)) return;
    const [port, dir] = bindings(ctx.model).find(b => b[2] === name) || [];
    need(!port, `Policy map ${name} is on ${port}: remove it there first (interface ${port}, then no service-policy ${wayWord(dir)} ${name}).`);
    delete policyMaps(ctx.model)[name]; tidy(ctx.model);
  },
  "qos.class": (ctx, [name]) => {
    const list = policy(ctx).classes;
    need(name === DEFAULT || own(classMaps(ctx.model), name), `There is no class map ${name} yet (class-map ${name}).`);
    if (!list.some(c => c.name === name)) {
      const last = list.findIndex(c => c.name === DEFAULT);   // class-default stays at the end
      list.splice(last < 0 ? list.length : last, 0, {name});
    }
    ctx.s.pclass = name;
  },
  "qos.no-class": (ctx, [name]) => { const p = policy(ctx); p.classes = p.classes.filter(c => c.name !== name); },
  "qos.priority": (ctx, [kbit]) => reserve(ctx, "priority", kbit),
  "qos.no-priority": ctx => reserve(ctx, "priority"),
  "qos.bandwidth": (ctx, [kbit]) => reserve(ctx, "bandwidth", kbit),
  "qos.no-bandwidth": ctx => reserve(ctx, "bandwidth"),
  "qos.set-dscp": (ctx, [value]) => { classEntry(ctx).setDscp = dscp(value); },
  "qos.no-set-dscp": ctx => { delete classEntry(ctx).setDscp; },
  "qos.police": police,
  "qos.no-police": ctx => { delete classEntry(ctx).police; },

  "qos.service-policy": (ctx, [name], dir) => {
    const port = ctx.s.iface;
    need(!/\.|^(tunnel|loopback|dialer|virtual)/i.test(port), `A service policy goes on a router port or serial line, not on ${port}.`);
    need(own(policyMaps(ctx.model), name), `There is no policy map ${name} yet (policy-map ${name}).`);
    const ifc = M.iface(ctx.model, port), now = ifc[KEY]?.[dir];
    need(now === undefined || now === name, `${port} already has policy map ${now} ${wayWord(dir)}: remove it first (no service-policy ${wayWord(dir)} ${now}).`);
    const note = fits(ctx, name, port, dir);
    (ifc[KEY] ||= {})[dir] = name;
    return note;
  },
  "qos.no-service-policy": (ctx, [name], dir) => {
    const ifc = M.iface(ctx.model, ctx.s.iface, false);
    if (!ifc?.[KEY]?.[dir]) return;
    need(name === undefined || ifc[KEY][dir] === name, `The ${wayWord(dir)} policy here is ${ifc[KEY][dir]}, not ${name}.`);
    delete ifc[KEY][dir];
    if (!Object.keys(ifc[KEY]).length) delete ifc[KEY];
  },
  "qos.not-built": (ctx, args, what) => { throw new Error(`${what.replaceAll("_", " ")} is not supported in this simulator.`); },
};

/** `no ip access-list` must not leave a class map that matches nothing without saying so. */
export function listInClassMap(model, list) {
  const found = Object.entries(classMaps(model)).find(([, c]) => c.rules.some(r => r.acl === list));
  if (!found) return null;
  const used = Object.entries(policyMaps(model)).filter(([, p]) => p.classes.some(c => c.name === found[0])).map(([name]) => name);
  return `Access list ${list} is used by class map ${found[0]}${used.length ? ` (in policy map ${used.join(", ")})` : ""}: take the match line out first.`;
}

// ---------------------------------------------------------------- running configuration

const ruleLine = r => r.dscp ? `match ip dscp ${r.dscp.map(dscpText).join(" ")}`
  : r.acl !== undefined ? `match access-group ${/^\d+$/.test(r.acl) ? "" : "name "}${r.acl}`
  : `match protocol ${r.protocol}`;
const classMapLines = (name, c) => [`class-map match-${c.match} ${name}`, ...c.rules.map(r => ` ${ruleLine(r)}`)];
const classLines = c => [...(c.priority !== undefined ? [`priority ${c.priority}`] : []), ...(c.bandwidth !== undefined ? [`bandwidth ${c.bandwidth}`] : []),
  ...(c.police ? [`police ${c.police.rate}${c.police.burst !== undefined ? ` ${c.police.burst}` : ""}`] : []), ...(c.setDscp !== undefined ? [`set ip dscp ${dscpText(c.setDscp)}`] : [])];
const policyMapLines = (name, p) => [`policy-map ${name}`, ...p.classes.flatMap(c => [` class ${c.name}`, ...classLines(c).map(line => `  ${line}`)])];

export const qosGlobalLines = model => [
  ...Object.entries(classMaps(model)).flatMap(([name, c]) => [...classMapLines(name, c), "!"]),
  ...Object.entries(policyMaps(model)).flatMap(([name, p]) => [...policyMapLines(name, p), "!"]),
];
export const qosIfaceLines = ifc => ["in", "out"].filter(d => ifc[KEY]?.[d]).map(d => ` service-policy ${wayWord(d)} ${ifc[KEY][d]}`);

// ---------------------------------------------------------------- spec <-> model

export function qosFromSpec(model, q) {
  if (!q) return;
  for (const k of ["classMaps", "policyMaps"]) if (q[k] && Object.keys(q[k]).length) maps(model)[k] = clone(q[k]);
  for (const [port, dirs] of Object.entries(q.bind || {})) M.iface(model, port)[KEY] = {...dirs};
}
export function qosToSpec(model, n) {
  const q = clone(M.services(model).qos || {});
  const bind = Object.fromEntries(Object.entries(M.interfaces(model)).filter(([, i]) => i[KEY]).map(([port, i]) => [port, {...i[KEY]}]));
  if (Object.keys(bind).length) q.bind = bind;
  if (Object.keys(q).length) n.qos = q;
}

// ---------------------------------------------------------------- show

const block = (title, lines) => [title, ...lines.map(l => `  ${l}`)].join("\n");
function named(ctx, all, name, what) {
  if (name === undefined) return Object.entries(all);
  if (!own(all, name)) return [];
  return [[name, all[name]]];
}

function interfaceReport(ctx, [port]) {
  const report = (ctx.state().qos || []).filter(r => port === undefined || r.port === port);
  if (!report.length) return {json: [], text: port === undefined ? "No interface has a service policy." : `${port} has no service policy.`};
  const text = report.map(r => {
    const waits = r.direction === "out" && !r.queued && r.classes.some(c => c.priority || c.bandwidth);
    return [`${r.port}: policy map ${r.policy}, ${wayWord(r.direction)}${r.rate ? `, line ${r.rate / 1000} kbit/s` : ""}`,
      ...(waits ? [`This port has no line rate, so nothing waits here and priority and bandwidth change nothing.`] : []),
      ctx.table(["Class", "Setting", "Packets", "Bytes", "Sent", "Queue drops", "Over rate", "Waiting"],
        r.classes.map(c => [c.name, classLines(c).join(", ") || "-", c.packets, c.bytes, c.sent, c.dropped, c.policed, c.waiting]))].join("\n");
  }).join("\n\n");
  return {json: report, text};
}

export const QOS_SHOWS = {
  "show.class-map": (ctx, [name]) => {
    const list = named(ctx, classMaps(ctx.model), name, "class map");
    return {json: Object.fromEntries(list), text: list.map(([n, c]) => block(`Class map ${n} (match-${c.match})`, c.rules.length ? c.rules.map(ruleLine) : ["matches nothing yet"])).join("\n") || (name === undefined ? "No class maps are configured." : `There is no class map ${name}.`)};
  },
  "show.policy-map": (ctx, [name]) => {
    const list = named(ctx, policyMaps(ctx.model), name, "policy map");
    return {json: Object.fromEntries(list), text: list.map(([n, p]) => block(`Policy map ${n}`, p.classes.flatMap(c => [`class ${c.name}`, ...classLines(c).map(line => `  ${line}`)]))).join("\n") || (name === undefined ? "No policy maps are configured." : `There is no policy map ${name}.`)};
  },
  "show.policy-map-interface": interfaceReport,
};
