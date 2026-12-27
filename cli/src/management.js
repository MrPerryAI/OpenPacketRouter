// Model edits and replayable output for the device-management commands.
import {management as wire, spec as format, logbus as bus} from "./engine-modules.js";
import {clone} from "./model.js";
import {aaaLines, hideKeys} from "./aaa.js";
import {monitoringLines} from "./monitoring.js";

const {scryptSecret, SCRYPT_SECRET, credentialDigest, defaultHostname, encodeText, decodeText, obscurePassword, revealPassword, sshReady} = wire;
export const management = model => model["openpacketrouter:management"] || {};
const need = (ok, message) => { if (!ok) throw new Error(message); };
const ensure = model => (model["openpacketrouter:management"] ||= {});
const startupKey = "openpacketrouter:startup-config";
const lineSettings = ({model, s}) => ensure(model)[s.line];
const verifyRemoteLine = (s, label) => { if (s.line !== "vty") throw new Error(`${label} applies to VTY lines`); };
const months = "January February March April May June July August September October November December".split(" ");

// Logging (management.logging in the spec): console level, buffer, syslog hosts, trap level, timestamps. Values equal to the device's factory
// defaults are not stored, so an untouched device has no `logging` key and the running configuration stays short.
const LOGGING = bus.LOGGING_DEFAULTS;
const loggingOf = model => ensure(model).logging ||= {};
function tidyLogging(model) {
  const m = ensure(model), l = m.logging; if (!l) return;
  if (l.console === LOGGING.console) delete l.console;
  if (l.buffered && l.buffered !== false && l.buffered.size === LOGGING.buffered.size && l.buffered.level === LOGGING.buffered.level) delete l.buffered;
  if (l.timestamps === LOGGING.timestamps) delete l.timestamps;
  if (l.trap === LOGGING.trap) delete l.trap;
  if (l.hosts && !l.hosts.length) delete l.hosts;
  if (!Object.keys(l).length) delete m.logging;
}
const levelWord = n => bus.levelName(n);

export const MANAGEMENT_HANDLERS = {
  "management.source": ({model}, [port], key) => { ensure(model)[key] = port; },
  "management.no-source": ({model}, _, key) => { delete ensure(model)[key]; },
  "ntp.server": ({model}, [address]) => {
    const n = ensure(model).ntp ||= {servers: []};
    if (n.servers.includes(address)) return;
    if (n.servers.length >= 4) throw new Error("At most four NTP servers.");
    n.servers.push(address);
  },
  "ntp.server-off": ({model}, [address]) => {
    const n = model["openpacketrouter:management"]?.ntp;
    if (!n?.servers.includes(address)) throw new Error(`${address} is not an NTP server of this device.`);
    n.servers = n.servers.filter(h => h !== address);
    if (!n.servers.length) delete model["openpacketrouter:management"].ntp;
  },
  "logging.on": () => {}, // Logging is always enabled.
  "logging.console": ({model}, [level]) => { loggingOf(model).console = level ?? LOGGING.console; tidyLogging(model); },
  "logging.console-off": ({model}) => { loggingOf(model).console = "off"; },
  "logging.buffered": ({model}, values, form = "default") => {
    const l = loggingOf(model), cur = l.buffered && l.buffered !== false ? l.buffered : LOGGING.buffered;
    l.buffered = form === "size" ? {size: values[0], level: cur.level} : form === "size-level" ? {size: values[0], level: values[1]}
      : form === "level" ? {size: cur.size, level: values[0]} : {...LOGGING.buffered};
    tidyLogging(model);
  },
  "logging.buffered-off": ({model}) => { loggingOf(model).buffered = false; },
  "logging.host": ({model}, [address]) => {
    const l = loggingOf(model), hosts = l.hosts ||= [];
    if (hosts.includes(address)) return;
    if (hosts.length >= 4) throw new Error("At most four syslog servers.");
    hosts.push(address);
  },
  "logging.host-off": ({model}, [address]) => {
    const l = model["openpacketrouter:management"]?.logging;
    if (!l?.hosts?.includes(address)) throw new Error(`${address} is not a logging host.`);
    l.hosts = l.hosts.filter(h => h !== address); tidyLogging(model);
  },
  "logging.trap": ({model}, [level]) => { loggingOf(model).trap = level; tidyLogging(model); },
  "logging.trap-default": ({model}) => { if (model["openpacketrouter:management"]?.logging) { delete model["openpacketrouter:management"].logging.trap; tidyLogging(model); } },
  "logging.timestamps": ({model}, _, mode) => { loggingOf(model).timestamps = mode; tidyLogging(model); },
  "logging.debug-timestamps": ({model}, _, mode) => { const l = loggingOf(model); if (mode) l.debugTimestamps = mode; else delete l.debugTimestamps; tidyLogging(model); },
  "management.set": ({model}, _, key) => { ensure(model)[key] = true; },
  "management.unset": ({model}, _, key) => { if (model["openpacketrouter:management"]) delete model["openpacketrouter:management"][key]; },
  // the first character is the delimiter; without a second one the lines that follow are the message, up to a line holding it
  "management.banner": ({model, s}, [typed], key) => {
    const delim = typed[0], rest = typed.slice(1), end = rest.indexOf(delim);
    if (end < 0) { s.pending = {type: "banner", key, delim, lines: rest ? [rest] : []}; return {out: `Enter the message. End with the character ${delim}`}; }
    need(end > 0, "The message is empty");
    ensure(model)[key] = rest.slice(0, end);
  },
  "management.domain": ({model}, [name]) => { ensure(model).domainName = name.toLowerCase(); },
  "management.rsa": ({model}, [bits = 2048]) => {
    const name = model.system.config.hostname, m = management(model);
    if (defaultHostname(name) || !m.domainName) throw new Error("Set a non-default hostname and an IP domain name first.");
    m.rsa = bits;
  },
  "management.ssh": ({model}) => { ensure(model).sshVersion = 2; },
  "management.ssh-limit": ({model}, [n], key) => { ensure(model)[key] = n; },
  "management.no-ssh-limit": ({model}, _, key) => { delete model["openpacketrouter:management"]?.[key]; },
  "aaa.new-model": ({model}) => { ensure(model).aaa ||= {newModel: true}; },
  "aaa.off": ({model}) => { delete ensure(model).aaa; },
  "management.credential": (ctx, values, param) => {
    const [where, kind, encoded] = param.split(":");
    const raw = values.at(-1);
    const shortest = ctx.model["openpacketrouter:management"]?.passwordMinLength;
    const current = management(ctx.model);
    const existing = where === "line" ? current[ctx.s.line] : where === "enable" ? current.enable : current.users?.[values[0]];
    need((encoded && encoded !== "scrypt") || !shortest || raw.length >= shortest || (kind === "password" && existing?.password === raw), `That password is too short: this device needs at least ${shortest} characters`);
    need(encoded !== "type9" || SCRYPT_SECRET.test(raw), "That is not a scrypt hash");
    const value = encoded === "scrypt" ? scryptSecret(raw) : kind === "secret" ? (encoded ? raw : credentialDigest(raw)) : (encoded ? revealPassword(raw) : raw);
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
  "management.clock": ({model}, values, order) => {
    const [time, day, month, year] = order === "month-first" ? [values[0], values[2], values[1], values[3]] : values;
    const typed = month.toLowerCase().replace(/^sept$/, "sep");
    const m = months.findIndex(value => [value.toLowerCase(), value.slice(0, 3).toLowerCase()].includes(typed));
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
/** `logging` of the spec as the commands that set it (only what differs from the factory defaults). */
export function loggingLines(l) {
  if (!l) return [];
  const out = [];
  if (l.timestamps === "datetime") out.push("service timestamps log datetime");
  else if (l.timestamps === "none") out.push("no service timestamps log");
  if (l.debugTimestamps) out.push(`service timestamps debug ${l.debugTimestamps === "datetime" ? "datetime msec" : "uptime"}`);
  if (l.console === "off") out.push("no logging console");
  else if (l.console !== undefined) out.push(`logging console ${levelWord(l.console)}`);
  if (l.buffered === false) out.push("no logging buffered");
  else if (l.buffered) {
    const sizeDiff = l.buffered.size !== LOGGING.buffered.size, levelDiff = l.buffered.level !== LOGGING.buffered.level;
    out.push(sizeDiff && levelDiff ? `logging buffered ${l.buffered.size} ${levelWord(l.buffered.level)}` : sizeDiff ? `logging buffered ${l.buffered.size}` : `logging buffered ${levelWord(l.buffered.level)}`);
  }
  if (l.trap !== undefined) out.push(`logging trap ${levelWord(l.trap)}`);
  for (const h of l.hosts || []) out.push(`logging host ${h}`);
  return out;
}
export function managementLines(model, includeClock = false) {
  const m = management(model), out = [];
  const secret = value => value.startsWith("$9$") ? `secret 9 ${value}` : `secret digest ${value}`;
  const password = value => m.passwordEncryption ? `7 ${obscurePassword(value)}` : value;
  for (const [key, name] of [["banner", "motd"], ["loginBanner", "login"], ["execBanner", "exec"]]) if (m[key] !== undefined) {
    const d = [..."^#%~@|$&+=;:*"].find(c => !m[key].includes(c)) ?? "\x03";
    out.push(m[key].includes("\n") ? `banner ${name} ${d}\n${m[key]}\n${d}` : `banner ${name} ${d}${m[key]}${d}`);
  }
  if (m.noDomainLookup) out.push("no ip domain-lookup");
  if (m.domainName) out.push(`ip domain-name ${m.domainName}`);
  if (m.rsa) out.push(`crypto key generate rsa modulus ${m.rsa}`);
  if (m.sshVersion) out.push(`ip ssh version ${m.sshVersion}`);
  if (m.sshTimeout !== undefined) out.push(`ip ssh time-out ${m.sshTimeout}`);
  if (m.sshRetries !== undefined) out.push(`ip ssh authentication-retries ${m.sshRetries}`);
  out.push(...aaaLines(m, password));
  if (includeClock && m.clock) out.push(clockCommand(m.clock));
  out.push(...loggingLines(m.logging));
  out.push(...monitoringLines(m));
  if (m.ntpSource) out.push(`ntp source ${m.ntpSource}`);
  if (m.loggingSource) out.push(`logging source-interface ${m.loggingSource}`);
  if (m.trapSource) out.push(`snmp-server trap-source ${m.trapSource}`);
  for (const h of m.ntp?.servers || []) out.push(`ntp server ${h}`);
  if (m.ntpUpdateCalendar) out.push("ntp update-calendar");
  if (m.loginDelay) out.push("login delay " + m.loginDelay);
  if (m.loginSuccess) out.push("login on-success log");
  if (m.loginFailure) out.push("login on-failure log");
  if (m.loginBlock) out.push(`login block-for ${m.loginBlock.seconds} attempts ${m.loginBlock.attempts} within ${m.loginBlock.within}`);
  if (m.passwordEncryption) out.push("service password-encryption");
  if (m.enable?.secret) out.push(`enable ${secret(m.enable.secret)}`);
  if (m.enable?.password) out.push(`enable password ${password(m.enable.password)}`);
  for (const [name, user] of Object.entries(m.users || {}))
  {
    const level = m.privileges?.[name] !== undefined ? ` privilege ${m.privileges[name]}` : "";
    out.push(user.secret ? `username ${name}${level} ${secret(user.secret)}` : `username ${name}${level} password ${password(user.password)}`);
  }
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
    if (line.authList) out.push(` login authentication ${line.authList}`);
    if (line.execList) out.push(` authorization exec ${line.execList}`);
    if (line.execTimeout !== undefined) out.push(` exec-timeout ${Math.floor(line.execTimeout / 60)} ${line.execTimeout % 60}`);
    if (line.loggingSynchronous) out.push(" logging synchronous");
    if (line.transport) out.push(` transport input ${line.transport}`);
    if (line.accessClass) out.push(` access-class ${line.accessClass} in`);
    out.push(" exit", "!");
  }
  if (m.passwordMinLength !== undefined) out.push(`security passwords min-length ${m.passwordMinLength}`);
  return out;
}
export function publicConfig(model) {
  const out = clone(model);
  function obscure(m, force = false) {
    if (!m || (!m.passwordEncryption && !force)) return;
    for (const entry of [m.enable, m.console, m.vty, ...Object.values(m.users || {})])
      if (entry?.password) entry.password = `7 ${obscurePassword(entry.password)}`;
    hideKeys(m, key => `7 ${obscurePassword(key)}`);
  }
  obscure(out["openpacketrouter:management"]);
  for (const s of [out["openpacketrouter:services"]?.supplicant, out[startupKey]?.node?.supplicant]) if (s?.password) s.password = `7 ${obscurePassword(s.password)}`;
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
    const json = {enabled: sshReady(m), version: m.sshVersion ?? (sshReady(m) ? 2 : null), modulus: m.rsa ?? null,
      identity: m.domainName ? `${model.system.config.hostname}.${m.domainName}` : null, transport: wire.vtyTransport(m),
      ...(m.sshTimeout !== undefined ? {timeout: m.sshTimeout} : {}), ...(m.sshRetries !== undefined ? {retries: m.sshRetries} : {})};
    const {timeout, attempts} = wire.sshLimits(m);
    return {json, text: [`SSH ${json.enabled ? "identity ready" : "identity incomplete"}`,
      `Version ${json.version ?? "unset"}, modulus ${json.modulus ?? "unset"}, identity ${json.identity ?? "unset"}, VTY transport ${json.transport}`,
      `Sign-in: ${attempts} password attempt${attempts === 1 ? "" : "s"}, within ${timeout} second${timeout === 1 ? "" : "s"}`].join("\n")};
  },
  // the simulator makes no key: only what was asked for and whose it is
  "show.ssh-key": ({model}) => {
    const m = management(model);
    if (!m.rsa) return {json: null, text: "No RSA key pair. Make one with crypto key generate rsa."};
    const json = {name: m.domainName ? `${model.system.config.hostname}.${m.domainName}` : model.system.config.hostname, modulus: m.rsa};
    return {json, text: [`Key name: ${json.name}`, "Usage: General Purpose Key", `Modulus: ${json.modulus} bits`, "The simulator makes no real key, so there is no key data to show."].join("\n")};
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
      `History size: ${t.historySize} commands`, "Applies to this session only."].join("\n")};
  },
  "show.clock-detail": ({backend, device, model}) => {
    const time = backend.clock(device, management(model).clock), source = management(model).ntp?.servers?.length ? "Time source: NTP" : "Time source: the device's own clock (clock set)";
    return {json: {time, source}, text: `${time}\n${source}`};
  },
  "show.login": ({model, backend, device}) => {
    const m = management(model), rule = m.loginBlock, live = backend.loginState?.(device) || {};
    const lines = [rule ? `Remote sign-in closes for ${rule.seconds} s after ${rule.attempts} failures within ${rule.within} s` : "No limit on failed sign-ins (login block-for sets one)",
      ...(m.loginDelay ? ["Wait " + m.loginDelay + " s after a failed remote sign-in"] : []),
      `Shortest password accepted: ${m.passwordMinLength ?? "any"}`,
      ...(rule ? [live.blockedFor > 0 ? `Remote sign-in is closed for another ${Math.ceil(live.blockedFor)} s` : `Recent failed sign-ins: ${live.failures || 0}`] : [])];
    return {json: {...(rule ? {blockFor: rule} : {}), passwordMinLength: m.passwordMinLength ?? null, ...live}, text: lines.join("\n")};
  },
  "show.clock": ({backend, device, model}) => {
    const time = backend.clock(device, management(model).clock);
    return {json: {time}, text: time};
  },
};
