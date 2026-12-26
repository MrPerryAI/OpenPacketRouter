// AAA commands: method lists, RADIUS and TACACS+ servers, the TACACS+ service of a server device, their config lines and show output.
import {management as wire} from "./engine-modules.js";
import * as M from "./model.js";

const {revealPassword, credentialDigest} = wire;
const KEY = "openpacketrouter:management";
const need = (ok, message) => { if (!ok) throw new Error(message); };
const ensure = model => (model[KEY] ||= {});
const aaa = model => { const a = ensure(model).aaa; need(a, "Turn on aaa new-model first."); return a; };
const running = model => model[KEY]?.aaa;
const TITLE = {radius: "RADIUS", tacacs: "TACACS+"};

/** "group radius local" -> ["radius", "local"]. */
function methods(text, allowed) {
  const words = text.trim().split(/\s+/), out = [];
  for (let i = 0; i < words.length; i++) {
    let method = words[i].toLowerCase();
    if (method === "group") method = (words[++i] || "").toLowerCase();
    else need(method !== "radius" && method !== "tacacs+", `Write group ${method}`);
    need(allowed.includes(method), `"${words[i] ?? "group"}" is not a method here: use ${allowed.map(m => ["radius", "tacacs+"].includes(m) ? "group " + m : m).join(", ")}`);
    out.push(method);
  }
  need(out.length <= 4, "At most four methods in a list.");
  return out;
}
const written = list => list.map(m => m === "radius" || m === "tacacs+" ? `group ${m}` : m).join(" ");
const LOGIN = ["radius", "tacacs+", "local", "enable", "line", "none"];
const EXEC = ["radius", "tacacs+", "local", "if-authenticated", "none"];

const block = (model, type) => (ensure(model)[type] ||= {});
function tidy(model, type) {
  const m = model[KEY], b = m?.[type];
  if (!b) return;
  if (b.servers && !b.servers.length) delete b.servers;
  if (!Object.keys(b).length) delete m[type];
}
function server(model, type, name, create = true) {
  const list = create ? (block(model, type).servers ||= []) : model[KEY]?.[type]?.servers || [];
  let found = list.find(x => x.name === name);
  if (!found && create) { need(list.length < 8, "At most eight servers."); list.push(found = {name}); }
  return found;
}
const selected = ({model, s}) => { need(s.aaaServer, "No server selected"); return server(model, s.aaaServer.type, s.aaaServer.name); };
function removeServer(model, type, name, oneLine) {
  const list = model[KEY]?.[type]?.servers, at = list?.findIndex(x => x.name === name && !!x.oneLine === oneLine) ?? -1;
  need(at >= 0, `No ${TITLE[type]} server ${name}`);
  list.splice(at, 1);
  tidy(model, type);
}
function dropKey(object, key, message) { need(object?.[key] !== undefined, message); delete object[key]; }

const service = model => M.services(model).tacacs ||= {clients: {}, users: {}};
const put = (config, field, key, value) => { config[field] = {...config[field], [key]: value}; };
function dropEntry(config, field, key, what) {
  need(config && Object.hasOwn(config[field] || {}, key), `No ${what} ${key}`);
  delete config[field][key];
  if (field === "users" && config.privilege) delete config.privilege[key];
  if (config.privilege && !Object.keys(config.privilege).length) delete config.privilege;
}

/** Every handler that takes a password or a key is `aaa.key:...`, which also keeps the line out of the command history. */
function key(ctx, values, param) {
  const [kind, type, form] = param.split(":");
  const read = (value, encoded) => encoded ? revealPassword(value) : value;
  if (kind === "server") { selected(ctx).key = read(values[0], form === "encoded"); return; }
  if (kind === "global") { block(ctx.model, type).key = read(values[0], form === "encoded"); return; }
  if (kind === "host" || kind === "host-ports") {
    const [address, ...rest] = values, entry = server(ctx.model, type, address);
    for (const field of ["authPort", "acctPort", "port", "key"]) delete entry[field];
    Object.assign(entry, {address, oneLine: true});
    if (kind === "host-ports") Object.assign(entry, type === "radius" ? {authPort: rest.shift(), acctPort: rest.shift()} : {port: rest.shift()});
    if (form) entry.key = read(rest[0], form === "encoded");
    return;
  }
  if (kind === "user") {
    const secret = type === "secret", encoded = form === "encoded";
    const [name, level, raw] = values, m = ensure(ctx.model);
    need(form !== "type9" || wire.SCRYPT_SECRET.test(raw), "That is not a scrypt hash");
    const value = form === "scrypt" ? wire.scryptSecret(credentialDigest(raw)) : secret ? (form === "type9" || encoded ? raw : credentialDigest(raw)) : read(raw, encoded);
    Object.defineProperty(m.users ||= {}, name, {value: {[type]: value}, enumerable: true, writable: true, configurable: true});
    m.privileges = {...m.privileges, [name]: level};
    return;
  }
  if (kind === "client") put(service(ctx.model), "clients", values[0], values[1]);
  else put(service(ctx.model), "users", values[0], values[1]);
}

export const AAA_HANDLERS = {
  "aaa.key": key,
  "aaa.login": ({model}, [name, text]) => {
    const a = aaa(model);
    a.login = {...a.login, [name]: methods(text, LOGIN)};
    if (name === "default") delete a.local;
  },
  "aaa.no-login": ({model}, [name]) => {
    const a = running(model);
    need(a && (a.login?.[name] || (name === "default" && a.local)), `No login list ${name}`);
    if (name === "default") delete a.local;
    if (a.login) { delete a.login[name]; if (!Object.keys(a.login).length) delete a.login; }
  },
  "aaa.enable": ({model}, [text]) => { aaa(model).enable = methods(text, LOGIN); },
  "aaa.no-enable": ({model}) => dropKey(running(model), "enable", "No enable list is set"),
  "aaa.exec": ({model}, [name, text]) => { const a = aaa(model); a.exec = {...a.exec, [name]: methods(text, EXEC)}; },
  "aaa.no-exec": ({model}, [name]) => {
    const a = running(model);
    need(a?.exec?.[name], `No exec authorization list ${name}`);
    delete a.exec[name]; if (!Object.keys(a.exec).length) delete a.exec;
  },
  "aaa.console": ({model}, _, on) => { if (on === "on") aaa(model).console = true; else dropKey(running(model), "console", "Console authorization is not on"); },
  "aaa.acct": ({model}, [text], when) => { aaa(model).acct = {default: {when, methods: methods(text, ["radius", "tacacs+"])}}; },
  "aaa.no-acct": ({model}) => dropKey(running(model), "acct", "Exec accounting is not on"),
  "aaa.server": ({model, s}, [name], type) => { server(model, type, name); s.aaaServer = {type, name}; },
  "aaa.no-server": ({model}, [name], type) => removeServer(model, type, name, false),
  "aaa.no-host": ({model}, [address], type) => removeServer(model, type, address, true),
  "aaa.address": (ctx, [address, authPort, acctPort]) => {
    const entry = selected(ctx);
    entry.address = address;
    delete entry.authPort; delete entry.acctPort;
    if (authPort !== undefined) Object.assign(entry, {authPort, acctPort});
  },
  "aaa.field": (ctx, [value], field) => { selected(ctx)[field] = value; },
  "aaa.field-off": (ctx, _, field) => {
    const entry = selected(ctx);
    dropKey(entry, field, `No ${field} is set for this server`);
    if (field === "address") { delete entry.authPort; delete entry.acctPort; }
  },
  "aaa.global": ({model}, [value], param) => {
    const [type, field] = param.split(":");
    if (field === "source") need(Object.keys(M.interfaces(model)).includes(value), `No interface ${value} is configured`);
    block(model, type)[field] = value;
  },
  "aaa.global-off": ({model}, _, param) => {
    const [type, field] = param.split(":");
    dropKey(model[KEY]?.[type], field, `No ${TITLE[type]} ${field} is set`);
    tidy(model, type);
  },
  "aaa.line": ({model, s}, [name], field) => { aaa(model); ensure(model)[s.line][field] = name; },
  "aaa.line-off": ({model, s}, _, field) => { delete ensure(model)[s.line][field]; },
  "aaa.service": ({model}) => { service(model); },
  "aaa.no-service": ({model}) => { delete M.services(model).tacacs; },
  "aaa.no-client": ({model}, [address]) => dropEntry(M.services(model).tacacs, "clients", address, "TACACS+ client"),
  "aaa.no-server-user": ({model}, [name], type) => dropEntry(M.services(model)[type], "users", name, `${TITLE[type]} user`),
  "aaa.server-privilege": ({model}, [name, level], type) => {
    const config = M.services(model)[type];
    need(config && Object.hasOwn(config.users, name), `Add the user ${name} first`);
    put(config, "privilege", name, level);
  },
  "aaa.no-server-privilege": ({model}, [name], type) => dropEntry(M.services(model)[type], "privilege", name, "privilege for"),
};

// ---- configuration lines
export function aaaLines(m, password) {
  const out = [], a = m.aaa;
  if (a) {
    out.push("aaa new-model");
    const login = {...(a.local ? {default: ["local"]} : {}), ...a.login};
    for (const [name, list] of Object.entries(login)) out.push(`aaa authentication login ${name} ${written(list)}`);
    if (a.dot1x) out.push(`aaa authentication dot1x default ${written(a.dot1x.default)}`);
    if (a.enable) out.push(`aaa authentication enable default ${written(a.enable)}`);
    if (a.console) out.push("aaa authorization console");
    for (const [name, list] of Object.entries(a.exec || {})) out.push(`aaa authorization exec ${name} ${written(list)}`);
    if (a.acct?.default) out.push(`aaa accounting exec default ${a.acct.default.when} ${written(a.acct.default.methods)}`);
  }
  const keyed = value => value === undefined ? "" : ` key ${password(value)}`;
  for (const type of ["radius", "tacacs"]) {
    const b = m[type];
    if (!b) continue;
    for (const s of b.servers || []) {
      const ports = type === "radius" ? (s.authPort !== undefined ? ` auth-port ${s.authPort} acct-port ${s.acctPort ?? 1813}` : "") : s.port !== undefined ? ` port ${s.port}` : "";
      if (s.oneLine) { out.push(`${type}-server host ${s.address}${ports}${keyed(s.key)}`); continue; }
      out.push(`${type} server ${s.name}`);
      if (s.address) out.push(` address ipv4 ${s.address}${type === "radius" ? ports : ""}`);
      if (type === "tacacs" && s.port !== undefined) out.push(` port ${s.port}`);
      if (s.key !== undefined) out.push(` key ${password(s.key)}`);
      if (s.timeout !== undefined) out.push(` timeout ${s.timeout}`);
      if (s.retransmit !== undefined) out.push(` retransmit ${s.retransmit}`);
      out.push(" exit");
    }
    if (b.key !== undefined) out.push(`${type}-server key ${password(b.key)}`);
    for (const field of ["timeout", "retransmit"]) if (b[field] !== undefined) out.push(`${type}-server ${field} ${b[field]}`);
    if (b.source !== undefined) out.push(`ip ${type} source-interface ${b.source}`);
  }
  return out;
}
/** Replace every shared key in a copy of management settings (show ... | json). */
export function hideKeys(m, hide) {
  for (const type of ["radius", "tacacs"]) for (const entry of [m[type], ...(m[type]?.servers || [])]) if (entry?.key) entry.key = hide(entry.key);
}
export function tacacsServiceLines(services) {
  const t = services.tacacs;
  if (!t) return [];
  return ["tacacs service",
    ...Object.entries(t.clients).map(([address, k]) => `tacacs client ${address} key ${k}`),
    ...Object.entries(t.users).map(([name, password]) => `tacacs user ${quoted(name)} password ${quoted(password)}`),
    ...Object.entries(t.privilege || {}).map(([name, level]) => `tacacs user ${quoted(name)} privilege ${level}`), "!"];
}
const quoted = text => /^[^\s"\\|]+$/.test(text) ? text : JSON.stringify(text);

// ---- show
function statistics(backend, device, type, m) {
  const node = backend.network?.()?.node(device), stats = (node?.l3 || node)?.aaaStats;
  const settings = m[type] || {};
  return (settings.servers || []).filter(s => s.address).map(s => {
    const port = type === "radius" ? s.authPort ?? 1812 : s.port ?? 49;
    const id = `${type === "radius" ? "radius" : "tacacs+"} ${s.address}:${port}`;
    return {name: s.name, address: s.address, port, state: "not asked yet", requests: 0, responses: 0, accepts: 0, rejects: 0, timeouts: 0, ...stats?.get(id), ...{type: TITLE[type]}};
  });
}
const describe = s => [`${s.type} server ${s.name}: ${s.address}, port ${s.port}`, `  State       ${s.state}`,
  `  Requests    ${s.requests}`, `  Accepted    ${s.accepts}`, `  Refused     ${s.rejects}`, `  No answer   ${s.timeouts}`].join("\n");
const report = list => ({json: list, text: list.length ? list.map(describe).join("\n") : "No servers are configured."});

export const AAA_SHOWS = {
  "show.aaa-servers": ({model, backend, device}) => report(["radius", "tacacs"].flatMap(t => statistics(backend, device, t, model[KEY] || {}))),
  "show.tacacs": ({model, backend, device}) => report(statistics(backend, device, "tacacs", model[KEY] || {})),
  "show.accounting-log": ({backend, device}) => {
    const json = (backend.network?.()?.node(device)?.accountingLog || []).map(e => ({...e, time: new Date(e.time).toISOString().slice(11, 19)}));
    return {json, text: json.length ? json.map(e => `${e.time}  ${e.action.padEnd(5)}  ${e.user || "(no name)"}  from ${e.client}  ${e.protocol}`).join("\n") : "No accounting records."};
  },
};
