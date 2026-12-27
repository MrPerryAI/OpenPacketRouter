import {setDeviceClock} from "./device-clock.js";
import {scrypt} from "./vendor/scrypt.js";
// Shared configuration and authentication primitives for the simulator's management plane.
import {startNtpClient} from "./apps.js";
import {Acl} from "./acl.js";
import {nodeModelPorts} from "./models.js";
import {AAA_SETTINGS} from "./aaa-config.js";
import {snmpSettingsOk} from "./snmp.js";
import {flowSettingsOk} from "./netmgmt.js";

export const toHex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
export const fromHex = text => Uint8Array.from(text.match(/../g) || [], s => parseInt(s, 16));
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", {fatal: true});
export const encodeText = text => toHex(encoder.encode(text));
export const decodeText = text => decoder.decode(fromHex(text));

// Reversible type-7-style display, using a project-specific XOR stream. It provides no security.
const passwordMask = (b, i) => b ^ ((0x59 + 37 * i) & 255);
export const obscurePassword = text => toHex(encoder.encode(text).map(passwordMask));
export const revealPassword = text => decoder.decode(fromHex(text).map(passwordMask));

// SHA-256 for deterministic, synchronous CLI replay in Node and the browser.
// The simulator deliberately uses an unsalted digest, including for the SSH teaching exchange.
const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
const rotate = (n, bits) => (n >>> bits) | (n << (32 - bits));
export function credentialDigest(text) {
  const data = encoder.encode(text), bytes = new Uint8Array(Math.ceil((data.length + 9) / 64) * 64);
  bytes.set(data); bytes[data.length] = 0x80;
  const padded = new DataView(bytes.buffer);
  padded.setBigUint64(bytes.length - 8, BigInt(data.length) * 8n);
  const hash = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  for (let block = 0; block < bytes.length; block += 64) {
    for (let i = 0; i < 16; i++) w[i] = padded.getUint32(block + i * 4);
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15], y = w[i - 2];
      const s0 = rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3), s1 = rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10);
      w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    let [a, b, c, d, e, f, g, h] = hash;
    for (let i = 0; i < 64; i++) {
      const s1 = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25);
      const t1 = h + s1 + ((e & f) ^ (~e & g)) + K[i] + w[i];
      const s0 = rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22);
      const t2 = s0 + ((a & b) ^ (a & c) ^ (b & c));
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    [a, b, c, d, e, f, g, h].forEach((value, i) => { hash[i] += value; });
  }
  return Array.from(hash, n => n.toString(16).padStart(8, "0")).join("");
}

const ITOA64 = "./0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const crypt64 = bytes => {
  let bits = 0, count = 0, out = "";
  for (const byte of bytes) { bits = ((bits << 8) | byte) & 0xffffff; count += 8; while (count >= 6) { count -= 6; out += ITOA64[(bits >> count) & 63]; } }
  return count ? out + ITOA64[(bits << (6 - count)) & 63] : out;
};
export const SCRYPT_SECRET = /^\$9\$[./0-9A-Za-z]{14}\$[./0-9A-Za-z]{43}$/;
/** `$9$salt$hash` of a password, as IOS type 9 makes it (scrypt, N 16384, r 1, p 1); a random salt when none is given. */
export function scryptSecret(password, salt = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(14)), b => ITOA64[b & 63]).join("")) {
  return `$9$${salt}$${crypt64(scrypt(password, salt, {N: 16384, r: 1, p: 1, dkLen: 32}))}`;
}

export function lineCredential(management, line, username) {
  if (line?.login === "local") return Object.hasOwn(management.users || {}, username) ? management.users[username] : null;
  return line?.login === "password" && line.password ? {password: line.password} : null;
}
/** The salt of a `$9$salt$hash` secret, or undefined. */
export const scryptSalt = secret => secret?.startsWith("$9$") ? secret.split("$")[2] : undefined;
/** Does a sign-in match? `digest` is the password's SHA-256. A scrypt secret needs the password, or the hash the signing-in side made with its salt. */
export function matchesCredential(credential, digest, password, proof) {
  if (!credential) return false;
  const secret = credential.secret;
  if (secret?.startsWith("$9$")) return password === undefined ? proof === secret : scryptSecret(password, scryptSalt(secret)) === secret;
  return (secret ?? credentialDigest(credential.password)) === digest;
}

export const hostnameOf = node => node.hostname ?? node.name;
export const validHostname = name => typeof name === "string" && /^[A-Za-z][\w-]*$/.test(name);
export const defaultHostname = name => /^(router|switch|host|server|new)$/i.test(name);
export const sshReady = m => !!m?.rsa && (m.sshVersion ?? 2) === 2;
/** What one SSH sign-in allows: seconds to finish it, and how many passwords may be tried (`ip ssh authentication-retries 0` still allows the one). */
export const sshLimits = m => ({timeout: m?.sshTimeout ?? 120, attempts: m?.sshRetries === undefined ? 3 : Math.max(1, m.sshRetries)});
export const vtyTransport = m => m?.vty?.transport ?? (m?.vty && (m.vty.login === "local" || m.aaa?.newModel) ? "ssh" : "none");
export const managementPort = protocol => protocol === "ssh" ? 22 : 23;

/** The listening line is selected using the TCP SYN's actual source and destination. */
export function remoteLineOpen(node, protocol) {
  const m = node.management;
  const line = m?.vty && m.aaa?.newModel ? {...m.vty, login: "aaa"} : m?.vty;   // aaa new-model: the method list decides (aaa.js)
  if (!line?.login || (line.login === "password" && !line.password)) return null;
  const transport = vtyTransport(m);
  if (transport !== protocol && transport !== "all") return null;
  if (protocol === "ssh" && (!sshReady(m) || !["local", "aaa"].includes(line.login))) return null;
  return line;
}

export function remoteLine(node, protocol, packet) {
  const line = remoteLineOpen(node, protocol);
  if (!line) return null;
  if (node.management?.loginBlock && node.loginBlockedUntil > node.net.time) return null;
  if (line.accessClass && !packet.src.includes(":")) {   // an access-class list is IPv4: it does not filter IPv6 sessions
    const match = node.managementAcl?.checkList(line.accessClass, packet);
    if (match?.log) node.logAclMatch(match, packet);
    if (!match?.permit) return null;
  }
  return line;
}

/** login delay: the seconds a try must still wait after a wrong password. The device answers late; it never refuses for this. */
export const loginWait = node => node.management?.loginDelay ? Math.max(0, (node.retryAt || 0) - node.net.time) : 0;
export function loginDelayed(node) { if (node.management?.loginDelay) node.retryAt = node.net.time + node.management.loginDelay; }
export function loginResult(node, success) {
  if (success ? node.management?.loginSuccess : node.management?.loginFailure)
    node.net.logbus?.emit(node.name, {facility:"LOGIN", severity:success ? 5 : 4,
      mnemonic:success ? "SUCCESS" : "FAILURE", text:success ? "Remote sign-in succeeded" : "Remote sign-in failed"});
}
/** login block-for: `attempts` refused remote sign-ins inside `within` seconds close the remote lines for `seconds`. */
export function loginFailed(node) {
  loginResult(node, false);
  loginDelayed(node);
  const rule = node.management?.loginBlock;
  if (!rule) return;
  const now = node.net.time;
  node.loginFails = [...(node.loginFails || []).filter(t => now - t < rule.within), now];
  if (node.loginFails.length < rule.attempts) return;
  node.loginFails = []; node.loginBlockedUntil = now + rule.seconds;
  node.log("tcp", `${rule.attempts} remote sign-ins refused within ${rule.within} s: remote sign-in is off for ${rule.seconds} s`);
}

export function attachManagement(node, cfg, acl) {
  if (node.management?.clock !== cfg?.clock) setDeviceClock(node, cfg?.clock);
  node.management = cfg;
  startNtpClient(node, cfg?.ntp);
  node.managementAcl = (cfg?.vty?.accessClass || cfg?.snmp?.communities?.some(c => c.acl)) && acl ? node.acl || new Acl(acl) : null;
}

// The snapshot contains one node, the device's directions of cable settings, and the shared delay.
// Cable endpoints and physical cable options live in the lab topology.
const clone = value => JSON.parse(JSON.stringify(value));
const localEnd = (ref, name) => ref.startsWith(name + ":");
const direction = [["shape", "loss"], ["shapeBack", "lossBack"]];
// What a device keeps apart from its settings: the power switch, the boot monitor, the configuration register and a saved
// configuration that was renamed aside. None of it belongs to a saved configuration, and a reload leaves it as it is.
const HARDWARE_STATE = ["modules", "powerOff", "bootMonitor", "configRegister", "configOld"];
// Teaching model for documented router and switch factory settings. Generic
// switches in existing specs also represent Linux bridges, with STP opt-in.
export function factoryNode(node, links) {
  const {name, kind, about, model, media, flash, powerAdapter, mac, macs} = node;   // the power adapter and the MAC addresses are hardware, not settings
  const state = Object.fromEntries(HARDWARE_STATE.filter(key => node[key] !== undefined).map(key => [key, clone(node[key])]));
  const fresh = {name, kind, ...(about !== undefined ? {about} : {}), ...(model !== undefined ? {model} : {}),
    ...(media !== undefined ? {media: clone(media)} : {}), ...(flash !== undefined ? {flash: clone(flash)} : {}), ...(powerAdapter !== undefined ? {powerAdapter} : {}), ...(mac !== undefined ? {mac} : {}), ...(macs !== undefined ? {macs: clone(macs)} : {}), ...state};
  const fixed = nodeModelPorts(node).map(p => p.name);
  const ports = fixed.length ? fixed : [...new Set([
    ...links.flatMap(link => link.slice(0, 2).filter(ref => localEnd(ref, name)).map(ref => ref.slice(name.length + 1))),
    ...Object.keys(media || {}),
  ])];
  if (kind === "router") {
    fresh.hostname = "Router";
    if (ports.length) fresh.shutdown = ports;
  } else if (kind === "switch") {
    fresh.hostname = "Switch";
    fresh.stp = {mode: "pvst"};   // a real Catalyst boots in PVST+ (teaching model, engine/src/pvst.js); generic switches in specs keep classic STP
    fresh.vlanDb = {};   // ports default to the model's switchport mode (dynamic auto, models.js); the VLAN database starts explicit: VLAN 1 and 1002-1005 only, as on a real switch
  }
  if (!fixed.length && kind !== "switch" && ports.length) fresh.ifaces = Object.fromEntries(ports.map(port => [port, null]));
  return fresh;
}

export function isBareModel(node) {
  return (node.kind === "router" || node.kind === "switch") && nodeModelPorts(node).length > 0 &&
    Object.keys(node).every(key => ["name", "kind", "about", "model", "media", "flash", "macs", ...HARDWARE_STATE].includes(key));
}

export function withFactoryDefaults(spec) {
  if (!spec.nodes.some(isBareModel)) return spec;
  return {...spec, nodes: spec.nodes.map(node => isBareModel(node) ? factoryNode(node, spec.links) : node)};
}

export function captureStartup(spec, name) {
  const {startupConfig, modules, flash, powerOff, bootMonitor, configRegister, configOld, powerAdapter, vlanDatDeleted, macs, ...node} = spec.nodes.find(n => n.name === name);
  const ports = {};
  for (const link of spec.links) for (const end of [0, 1]) {
    if (!localEnd(link[end], name)) continue;
    const [shape, loss] = direction[end];
    const cfg = {...(link.length > 2 ? {delay: link[2]} : {}),
      ...(link[3]?.[shape] ? {shape: link[3][shape]} : {}), ...(link[3]?.[loss] ? {loss: link[3][loss]} : {})};
    if (Object.keys(cfg).length) Object.defineProperty(ports, link[end].slice(name.length + 1), {value: cfg, enumerable: true});
  }
  // A saved configuration must not set the clock back when it is restored.
  if (node.management?.clock) {
    const {clock, ...settings} = node.management;
    if (Object.keys(settings).length) node.management = settings;
    else delete node.management;
  }
  return clone({node, ...(Object.keys(ports).length ? {ports} : {})});
}

/** A switch keeps its VLANs in flash (vlan.dat), not in the startup configuration: they stay as they are through a restart or a power cut,
 *  saved or not, and after the configuration is erased. */
const onPorts = node => Object.values(node.vlans || {}).flatMap(p => [p.access ?? p.pvid, p.voice, ...(Array.isArray(p.trunk) ? p.trunk : []), ...(p.tagged || [])]);
const realIds = ids => [...new Set(ids.map(Number))].filter(id => id > 1 && id < 1002).sort((a, b) => a - b);
const vlanIdsOf = node => realIds(node.vlanDb !== undefined ? Object.keys(node.vlanDb) : [...(node.vlanIds || []), ...Object.keys(node.vlanNames || {}), ...onPorts(node)]);
/** A switch's vlan.dat: there once it has a VLAN of its own, until it is deleted. */
export const hasVlanDat = node => node.kind === "switch" && !node.vlanDatDeleted && vlanIdsOf(node).length > 0;
/** After vlan.dat was deleted, any change to the VLANs writes it again. */
export function rewriteVlanDat(before, after) {
  const held = node => JSON.stringify(node.vlanDb ?? [vlanIdsOf(node), node.vlanNames ?? {}]);
  if (!after.vlanDatDeleted || held(before) === held(after)) return after;
  const {vlanDatDeleted, ...rest} = after;
  return rest;
}

function keepVlanDatabase(config, old) {
  if (old.vlanDatDeleted) {   // started without the file: VLAN 1 and 1002 to 1005 only
    config.vlanDb = {}; delete config.vlanIds; delete config.vlanNames;
    return;
  }
  if (old.vlanDb !== undefined || config.vlanDb !== undefined) {
    // (starting from factory settings, a switch whose VLANs were only implied by its ports and names gets them written out)
    config.vlanDb = old.vlanDb !== undefined ? clone(old.vlanDb)
      : Object.fromEntries(realIds([...(old.vlanIds || []), ...Object.keys(old.vlanNames || {}), ...onPorts(old)]).map(id => [id, old.vlanNames?.[id] ? {name: old.vlanNames[id]} : {}]));
    delete config.vlanIds; delete config.vlanNames;
    return;
  }
  const named = Object.keys(old.vlanNames || {}).map(Number), still = new Set(realIds(onPorts(config)));
  const ids = realIds([...(old.vlanIds || []), ...onPorts(old).filter(id => !still.has(Number(id)))]).filter(id => !named.includes(id));
  if (ids.length) config.vlanIds = ids; else delete config.vlanIds;
  if (old.vlanNames !== undefined) config.vlanNames = clone(old.vlanNames); else delete config.vlanNames;
}

/** `vlanDat: false` reads the saved configuration on its own, as it was saved, not as the device would start now. */
export function bootSpec(spec, name, startup, {vlanDat = true} = {}) {
  if (!startup) return spec;
  const saved = clone(startup);
  const next = clone(spec), index = next.nodes.findIndex(n => n.name === name);
  const old = next.nodes[index];
  if (saved.node.kind !== old.kind) throw new Error("The saved configuration is for a different device kind");
  const {name: previousName, ...config} = saved.node;
  // Older snapshots stored the configured hostname as the node name.
  if (!Object.hasOwn(config, "hostname") && previousName !== name) config.hostname = previousName;
  if (old.management?.clock) (config.management ||= {}).clock = old.management.clock;
  if (old.flash !== undefined) config.flash = old.flash;
  if (old.kind === "switch" && vlanDat) keepVlanDatabase(config, old);
  for (const key of HARDWARE_STATE) if (old[key] !== undefined) config[key] = old[key];
  if (old.powerAdapter !== undefined) config.powerAdapter = old.powerAdapter;
  else delete config.powerAdapter;
  for (const hardware of ["mac", "macs"]) {
    if (old[hardware] !== undefined) config[hardware] = old[hardware];
    else delete config[hardware];
  }
  if (old.model !== undefined) config.model = old.model;
  if (old.media !== undefined) config.media = {...config.media, ...old.media};
  next.nodes[index] = {name, ...config, ...(Object.hasOwn(old, "startupConfig") ? {startupConfig: old.startupConfig} : {})};
  next.links = next.links.map(link => {
    const ends = [0, 1].filter(end => localEnd(link[end], name));
    if (!ends.length) return link;
    const opts = {...link[3]};
    let delay;
    for (const end of ends) {
      const port = link[end].slice(name.length + 1);
      const cfg = Object.hasOwn(saved.ports || {}, port) ? saved.ports[port] : {};
      [opts[direction[end][0]], opts[direction[end][1]]] = [cfg.shape, cfg.loss];
      for (const option of direction[end]) if (!opts[option]) delete opts[option];
      delay = cfg.delay;
    }
    const refs = link.slice(0, 2);
    if (Object.keys(opts).length) return [...refs, delay ?? 1, opts];
    return delay === undefined ? refs : [...refs, delay];
  });
  return next;
}

/** The address of a chosen source interface, or undefined when packets must leave with the outgoing interface's own: no such
 *  interface, no address on it, or it is down. */
export const sourceAddress = (stack, port) => { const i = stack.ifaces?.[port]; return i?.ip && stack.linkUp(i) ? i.ip : undefined; };

const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const word = value => typeof value === "string" && /^[A-Za-z][\w.-]*$/.test(value);
const portName = value => typeof value === "string" && /^[A-Za-z][\w./ -]*$/.test(value);   // GigabitEthernet0/0.10, lo0, vlan1
const password = value => typeof value === "string" && /^[!-~]{1,128}$/.test(value);
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const integer = (value, lo, hi) => Number.isInteger(value) && value >= lo && value <= hi;
const date = value => typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().replace(".000", "") === value;

function objectProblems(value, checks, prefix = "") {
  if (!object(value)) return [[prefix, "expected an object"]];
  return Object.entries(value).flatMap(([key, data]) => Object.hasOwn(checks, key) && checks[key](data) ? [] : [[prefix + key, "invalid or unknown setting"]]);
}
const message = v => typeof v === "string" && !!v && !v.includes("\r");
export function managementProblems(value, name) {
  const credential = data => !objectProblems(data, {password, secret: v => digest(v) || SCRYPT_SECRET.test(v)}).length && Object.keys(data).length > 0;
  const line = {password, login: v => ["local", "password"].includes(v), authList: word, execList: word,
    execTimeout: v => integer(v, 0, 35791 * 60 + 59), loggingSynchronous: v => v === true};
  const out = objectProblems(value, {
    ntpSource: portName, loggingSource: portName, trapSource: portName,
    domainName: word, noDomainLookup: v => v === true, passwordEncryption: v => v === true,
    banner: message, loginBanner: message, execBanner: message, loginDelay: x => integer(x, 1, 10), loginSuccess: x => x === true, loginFailure: x => x === true, clock: date,
    enable: credential, users: v => object(v) && Object.entries(v).every(([k, c]) => word(k) && credential(c) && Object.keys(c).length === 1),
    rsa: v => integer(v, 512, 4096) && word(value.domainName) && !defaultHostname(name), sshVersion: v => v === 2,
    sshTimeout: v => integer(v, 1, 120), sshRetries: v => integer(v, 0, 5),
    logging: v => !objectProblems(v, {console: l => l === "off" || integer(l, 0, 7), buffered: b => b === false || (object(b) && !objectProblems(b, {size: n => integer(n, 4096, 2147483647), level: l => integer(l, 0, 7)}).length),
      timestamps: t => ["uptime", "datetime", "none"].includes(t), debugTimestamps: t => ["uptime", "datetime"].includes(t), trap: l => integer(l, 0, 7), hosts: h => Array.isArray(h) && h.length > 0 && h.length <= 4 && h.every(x => typeof x === "string" && /^(\d{1,3}\.){3}\d{1,3}$/.test(x)) && new Set(h).size === h.length}).length,
    ntp: v => !objectProblems(v, {servers: h => Array.isArray(h) && h.length > 0 && h.length <= 4 && h.every(x => typeof x === "string" && /^(\d{1,3}\.){3}\d{1,3}$/.test(x)) && new Set(h).size === h.length}).length,
    passwordMinLength: v => integer(v, 0, 16), ntpUpdateCalendar: v => v === true,
    loginBlock: v => !objectProblems(v, {seconds: x => integer(x, 1, 65535), attempts: x => integer(x, 1, 65535), within: x => integer(x, 1, 65535)}).length,
    ...AAA_SETTINGS, snmp: snmpSettingsOk, flow: flowSettingsOk,
    console: v => !objectProblems(v, line).length,
    vty: v => object(v) && [4, 15].includes(v.last) && !objectProblems(v, {...line,
      last: v => [4, 15].includes(v), transport: v => ["ssh", "telnet", "all", "none"].includes(v),
      accessClass: v => typeof v === "string" && /^[a-z0-9][\w.-]*$/i.test(v)}).length,
  });
  return out;
}

export function startupProblems(value, kind) {
  if (value === null) return [];
  if (!object(value) || !object(value.node) || ["startupConfig", "flash", ...HARDWARE_STATE].some(key => Object.hasOwn(value.node, key)) ||
      typeof value.node.name !== "string" || !value.node.name || value.node.name.includes(":") ||
      !["switch", "router", "host", "server"].includes(value.node.kind) || (kind && value.node.kind !== kind))
    return [["node", "expected a saved node of the same kind without startup or flash storage"]];
  const out = objectProblems(value, {node: () => true, ports: object, pending: object});   // pending: CLI settings the spec cannot hold yet (a DHCP pool without its range), by model section
  if (value.node.hostname !== undefined && !validHostname(value.node.hostname)) out.push(["node.hostname", "hostname must start with a letter and use letters, digits, hyphens or underscores"]);
  if (value.node.management !== undefined) out.push(...managementProblems(value.node.management, hostnameOf(value.node)).map(([key, msg]) => [`node.management.${key}`, msg]));
  if (object(value.ports)) for (const [port, cfg] of Object.entries(value.ports)) {
    out.push(...objectProblems(cfg, {delay: v => Number.isFinite(v) && v >= 0, shape: object, loss: object}, `ports.${port}.`));
  }
  return out;
}
