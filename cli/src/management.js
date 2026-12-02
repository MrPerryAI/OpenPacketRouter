// Model edits and replayable output for the device-management commands.
import {management as wire, spec as format} from "./engine-modules.js";
import {clone} from "./model.js";

const {credentialDigest, defaultHostname, encodeText, decodeText, obscurePassword, revealPassword, sshReady} = wire;
export const management = model => model["openpacketrouter:management"] || {};
const ensure = model => (model["openpacketrouter:management"] ||= {});
const startupKey = "openpacketrouter:startup-config";
const lineSettings = ({model, s}) => ensure(model)[s.line];
const verifyRemoteLine = (s, label) => { if (s.line !== "vty") throw new Error(`${label} applies to VTY lines`); };
const months = "January February March April May June July August September October November December".split(" ");

export const MANAGEMENT_HANDLERS = {
  "management.set": ({model}, _, key) => { ensure(model)[key] = true; },
  "management.unset": ({model}, _, key) => { if (model["openpacketrouter:management"]) delete model["openpacketrouter:management"][key]; },
  "management.banner": ({model}, [banner]) => { ensure(model).banner = banner; },
  "management.domain": ({model}, [name]) => { ensure(model).domainName = name.toLowerCase(); },
  "management.rsa": ({model}, [bits = 2048]) => {
    const name = model.system.config.hostname, m = management(model);
    if (defaultHostname(name) || !m.domainName) throw new Error("Set a non-default hostname and an IP domain name first.");
    m.rsa = bits;
  },
  "management.ssh": ({model}) => { ensure(model).sshVersion = 2; },
  "management.credential": (ctx, values, param) => {
    const [where, kind, encoded] = param.split(":");
    const raw = values.at(-1);
    const value = kind === "secret" ? (encoded ? raw : credentialDigest(raw)) : (encoded ? revealPassword(raw) : raw);
    if (where === "line") { lineSettings(ctx).password = value; return; }
    const m = ensure(ctx.model);
    if (where === "enable") (m.enable ||= {})[kind] = value;
    else Object.defineProperty(m.users ||= {}, values[0], {value: {[kind]: value}, enumerable: true, writable: true, configurable: true});
  },
  "management.line": ({model, s}, _, param) => {
    const m = ensure(model);
    s.line = param === "console" ? "console" : "vty";
    const selected = m[s.line] ||= {};
    if (s.line === "vty") selected.last = +param;
  },
  "management.line-set": (ctx, _, param) => {
    const [key, value] = param.split(":");
    if (key === "transport") verifyRemoteLine(ctx.s, "Transport input");
    lineSettings(ctx)[key] = value ?? true;
  },
  "management.line-unset": (ctx, _, key) => { delete lineSettings(ctx)[key]; },
  "management.timeout": (ctx, [minutes, seconds = 0]) => { lineSettings(ctx).execTimeout = minutes * 60 + seconds; },
  "management.access-class": (ctx, [list]) => {
    verifyRemoteLine(ctx.s, "An access class");
    lineSettings(ctx).accessClass = list;
  },
  "management.clock": ({model}, [time, day, month, year]) => {
    const m = months.findIndex(value => [value.toLowerCase(), value.slice(0, 3).toLowerCase()].includes(month.toLowerCase()));
    if (m < 0) throw new Error("Use an English month name or its three-letter abbreviation.");
    const stamp = `${year}-${String(m + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}T${time}Z`;
    const date = new Date(stamp);
    if (date.getUTCDate() !== day) throw new Error("That date does not exist.");
    ensure(model).clock = stamp;
  },
  "startup.snapshot": ({model}, [data]) => {
    if (data === "none") { model[startupKey] = null; return; }
    try {
      const snapshot = JSON.parse(decodeText(data));
      if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot) || format.startupProblems(snapshot).length) throw new Error();
      model[startupKey] = snapshot;
    } catch { throw new Error("The saved configuration encoding is invalid."); }
  },
};

function clockCommand(stamp) {
  const [year, month, day, time] = stamp.split(/[-TZ]/);
  return `clock set ${time} ${+day} ${months[+month - 1]} ${year}`;
}
export function managementLines(model) {
  const m = management(model), out = [];
  const password = value => m.passwordEncryption ? `7 ${obscurePassword(value)}` : value;
  if (m.banner !== undefined) out.push(`banner motd ^${m.banner}^`);
  if (m.noDomainLookup) out.push("no ip domain-lookup");
  if (m.domainName) out.push(`ip domain-name ${m.domainName}`);
  if (m.rsa) out.push(`crypto key generate rsa modulus ${m.rsa}`);
  if (m.sshVersion) out.push(`ip ssh version ${m.sshVersion}`);
  if (m.clock) out.push(clockCommand(m.clock));
  if (m.passwordEncryption) out.push("service password-encryption");
  if (m.enable?.secret) out.push(`enable secret digest ${m.enable.secret}`);
  if (m.enable?.password) out.push(`enable password ${password(m.enable.password)}`);
  for (const [name, user] of Object.entries(m.users || {}))
    out.push(user.secret ? `username ${name} secret digest ${user.secret}` : `username ${name} password ${password(user.password)}`);
  if (out.length) out.push("!");
  return out;
}
export function managementLineSections(model) {
  const m = management(model), out = [];
  for (const [name, line] of [["console 0", m.console], [`vty 0 ${m.vty?.last}`, m.vty]]) {
    if (!line) continue;
    out.push(`line ${name}`);
    if (line.password) out.push(` password ${m.passwordEncryption ? `7 ${obscurePassword(line.password)}` : line.password}`);
    if (line.login) out.push(line.login === "local" ? " login local" : " login");
    if (line.execTimeout !== undefined) out.push(` exec-timeout ${Math.floor(line.execTimeout / 60)} ${line.execTimeout % 60}`);
    if (line.loggingSynchronous) out.push(" logging synchronous");
    if (line.transport) out.push(` transport input ${line.transport}`);
    if (line.accessClass) out.push(` access-class ${line.accessClass} in`);
    out.push(" exit", "!");
  }
  return out;
}
export function startupLines(model) {
  if (!Object.hasOwn(model, startupKey)) return [];
  const snapshot = model[startupKey];
  return [`startup-config snapshot ${snapshot === null ? "none" : encodeText(JSON.stringify(snapshot))}`, "!"];
}

export function publicConfig(model) {
  const out = clone(model);
  function obscure(m, force = false) {
    if (!m || (!m.passwordEncryption && !force)) return;
    for (const entry of [m.enable, m.console, m.vty, ...Object.values(m.users || {})])
      if (entry?.password) entry.password = `7 ${obscurePassword(entry.password)}`;
  }
  obscure(out["openpacketrouter:management"]);
  obscure(out[startupKey]?.node?.management, management(out).passwordEncryption);
  return out;
}

export const MANAGEMENT_SHOWS = {
  "show.startup-config": ({backend, device}) => {
    const r = backend.showStartup(device);
    return r.json === null ? {...r, text: "startup-config is not present: nothing has been saved yet (write memory, or copy running-config startup-config)."} : r;
  },
  "show.ip-ssh": ({model}) => {
    const m = management(model);
    const json = {enabled: sshReady(m), version: m.sshVersion ?? null, modulus: m.rsa ?? null,
      identity: m.domainName ? `${model.system.config.hostname}.${m.domainName}` : null, transport: m.vty?.transport ?? "none"};
    return {json, text: [`SSH ${json.enabled ? "identity ready" : "identity incomplete"}`,
      `Version ${json.version ?? "unset"}, modulus ${json.modulus ?? "unset"}, identity ${json.identity ?? "unset"}, VTY transport ${json.transport}`].join("\n")};
  },
  "show.users": ({session, device}) => {
    const json = session.users(device);
    return {json, text: json.length ? json.map(u => `${u.line}  ${u.username ?? "(line login)"}`).join("\n") : "No signed-in sessions."};
  },
  "show.history": ({session}) => {
    const json = session.history();
    return {json, text: json.join("\n")};
  },
  "show.terminal": ({session}) => {
    const t = session.terminal();
    return {json: t, text: [`Length: ${t.length === 0 ? "0 lines (paging off)" : t.length + " lines"}, width: ${t.width} columns`,
      `History size: ${t.historySize} commands`, "Terminal settings belong to this session only (teaching model)."].join("\n")};
  },
  "show.clock": ({backend, device, model}) => {
    const time = backend.clock(device, management(model).clock);
    return {json: {time}, text: time};
  },
};
