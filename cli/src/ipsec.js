// IPsec VPNs of a router (engine/src/ipsec.js): the commands, their configuration lines and the show commands.
// The global settings live in the model's services as `crypto` (the engine's spec without `bind`); an interface keeps the name of its crypto map
// as "openpacketrouter:crypto-map", and a tunnel its IPsec profile among its tunnel settings (tunnel.js).
import * as M from "./model.js";
import {ipsec as engine} from "./engine-modules.js";


export const CRYPTO_MAP = "openpacketrouter:crypto-map";
const table = (head, rows) => {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map(r => String(r[i] ?? "").length)) + 2);
  return [head, ...rows].map(r => r.map((c, i) => String(c ?? "").padEnd(w[i])).join("").trimEnd()).join("\n");
};
const need = (cond, msg) => { if (!cond) throw new Error(msg); };

// ---- the settings tree ---------------------------------------------------------------------------------------------

const get = (model, path) => path.reduce((o, k) => o?.[k], M.services(model).crypto);
/** The object at `path`, made if it is not there. */
function make(model, path) {
  let at = M.services(model).crypto ||= {};
  for (const k of path) at = Object.hasOwn(at, k) ? at[k] : (at[k] = {});
  return at;
}
/** Delete what is at `path`, then every group (not entry) it leaves empty. */
function remove(model, path, what) {
  const parent = get(model, path.slice(0, -1));
  need(parent && Object.hasOwn(parent, path.at(-1)), `${what} is not configured`);
  delete parent[path.at(-1)];
  prune(model);
}
const GROUPS_OF_ENTRIES = [["isakmp", "policies"], ["isakmp", "keys"], ["ikev2", "proposals"], ["ikev2", "policies"], ["ikev2", "keyrings"], ["ikev2", "profiles"], ["isakmp"], ["ikev2"], ["transformSets"], ["maps"], ["profiles"]];
function prune(model) {
  const services = M.services(model), c = services.crypto;
  if (!c) return;
  for (const [a, b] of GROUPS_OF_ENTRIES) {
    const parent = b ? c[a] : c, key = b ?? a;
    if (parent?.[key] && !Object.keys(parent[key]).length) delete parent[key];
  }
  if (!Object.keys(c).length) delete services.crypto;
}

/** Enter a configuration mode for the entry at `path`. */
const enter = (ctx, path) => { make(ctx.model, path); ctx.s.crypto = {path}; };
const here = ctx => { const at = ctx.s.crypto && get(ctx.model, ctx.s.crypto.path); need(at, "That entry is gone: enter it again"); return at; };
const set = (key, value) => ctx => { here(ctx)[key] = value; };
const unset = key => ctx => { delete here(ctx)[key]; };
const inMap = ctx => ctx.s.crypto.path[0] === "maps";

// ---- words to settings ---------------------------------------------------------------------------------------------

function cipher(words) {
  const [name, bits, ...more] = words.toLowerCase().split(/\s+/);
  const value = name === "aes" || name === "aes-cbc-128" ? (bits && bits !== "128" ? `aes-${bits}` : "aes") : name === "aes-cbc-192" ? "aes-192" : name === "aes-cbc-256" ? "aes-256" : name;
  need(!more.length && (!bits || name === "aes") && Object.hasOwn(engine.ENCRYPTION, value), "Choose des, 3des or aes (128, 192 or 256)");
  return value;
}
const HASH = {sha: "sha", sha1: "sha", sha256: "sha256", md5: "md5"};
const hash = word => { const h = HASH[word.toLowerCase()]; need(h, "Choose sha, sha256 or md5"); return h; };
const group = word => { need(engine.GROUPS.includes(+word), `Choose a group from ${engine.GROUPS.join(", ")}`); return +word; };

function transforms(text) {
  const words = text.toLowerCase().split(/\s+/), out = {};
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const hmac = /^esp-(sha|sha256|md5)-hmac$/.exec(w);
    if (hmac) { need(!out.integrity, "Give one integrity transform"); out.integrity = hmac[1]; continue; }
    need(!out.encryption && /^esp-(des|3des|aes)$/.test(w), "Transforms are esp-aes, esp-aes 256, esp-3des or esp-des, then esp-sha-hmac, esp-sha256-hmac or esp-md5-hmac");
    out.encryption = cipher(/^(128|192|256)$/.test(words[i + 1] ?? "") ? `${w.slice(4)} ${words[++i]}` : w.slice(4));
  }
  need(out.encryption, "A transform set needs an encryption transform, for example esp-aes");
  return out;
}

// ---- handlers ------------------------------------------------------------------------------------------------------

const transformInUse = (model, name) => {
  const c = M.services(model).crypto || {};
  return [...Object.values(c.maps || {}).flatMap(Object.values), ...Object.values(c.profiles || {})].some(e => e.transformSet === name);
};

export const IPSEC_HANDLERS = {
  "crypto.policy": (ctx, [number]) => enter(ctx, ["isakmp", "policies", String(+number)]),
  "crypto.no-policy": (ctx, [number]) => remove(ctx.model, ["isakmp", "policies", String(+number)], `ISAKMP policy ${number}`),
  "crypto.encryption": (ctx, [words]) => { here(ctx).encryption = cipher(words); },
  "crypto.no-encryption": unset("encryption"),
  "crypto.hash": (ctx, [word]) => { here(ctx).hash = hash(word); },
  "crypto.no-hash": unset("hash"),
  "crypto.integrity": (ctx, [word]) => { here(ctx).integrity = hash(word); },
  "crypto.no-integrity": unset("integrity"),
  "crypto.group": (ctx, [number]) => { here(ctx).group = group(number); },
  "crypto.no-group": unset("group"),
  "crypto.pre-share": set("authentication", "pre-share"),
  "crypto.rsa-sig": set("authentication", "rsa-sig"),
  "crypto.no-authentication": unset("authentication"),
  "crypto.lifetime": (ctx, [seconds]) => set("lifetime", +seconds)(ctx),
  "crypto.no-lifetime": unset("lifetime"),
  "crypto.key": (ctx, [key, address, mask]) => {
    need(mask === undefined || mask === (address === "0.0.0.0" ? "0.0.0.0" : "255.255.255.255"), "A key is for one peer (mask 255.255.255.255) or for every peer (0.0.0.0 0.0.0.0)");
    make(ctx.model, ["isakmp", "keys"])[address] = key;
  },
  "crypto.no-key": (ctx, args) => remove(ctx.model, ["isakmp", "keys", args.at(-1)], `A key for ${args.at(-1)}`),

  // handler "crypto.keepalive[:periodic|on-demand]": SECONDS [RETRY]
  "crypto.keepalive": (ctx, [seconds, retry], mode) => {
    make(ctx.model, ["isakmp"]).keepalive = {seconds: +seconds, ...(retry !== undefined ? {retry: +retry} : {}), ...(mode === "periodic" ? {periodic: true} : {})};
  },
  "crypto.no-keepalive": ctx => remove(ctx.model, ["isakmp", "keepalive"], "A keepalive"),
  "crypto.dpd": (ctx, [interval, retry], mode) => { here(ctx).dpd = {interval: +interval, retry: +retry, mode}; },
  "crypto.no-dpd": unset("dpd"),

  "crypto.transform-set": (ctx, [name, text]) => {
    const wanted = transforms(text), sets = make(ctx.model, ["transformSets"]), mode = sets[name]?.mode;
    sets[name] = {...wanted, ...(mode ? {mode} : {})};
    ctx.s.crypto = {path: ["transformSets", name]};
  },
  "crypto.no-transform-set": (ctx, [name]) => {
    need(!transformInUse(ctx.model, name), `Transform set ${name} is used by a crypto map or an IPsec profile: take it out of there first`);
    remove(ctx.model, ["transformSets", name], `Transform set ${name}`);
  },
  "crypto.tunnel-mode": unset("mode"),
  "crypto.transport-mode": set("mode", "transport"),

  "crypto.map": (ctx, [name, seq]) => {
    const fresh = !get(ctx.model, ["maps", name, String(+seq)]);
    enter(ctx, ["maps", name, String(+seq)]);
    if (fresh) return {out: "This entry protects nothing until it has a peer, a transform set and an access list."};
  },
  "crypto.no-map-entry": (ctx, [name, seq]) => remove(ctx.model, ["maps", name, String(+seq)], `Crypto map ${name} ${seq}`),
  "crypto.no-map": (ctx, [name]) => remove(ctx.model, ["maps", name], `Crypto map ${name}`),
  "crypto.peer": (ctx, [address]) => set("peer", address)(ctx),
  "crypto.no-peer": unset("peer"),
  "crypto.set-transform": (ctx, [name]) => {
    need(get(ctx.model, ["transformSets", name]), `There is no transform set named ${name}: create it first`);
    here(ctx).transformSet = name;
  },
  "crypto.no-set-transform": unset("transformSet"),
  "crypto.match": (ctx, [acl]) => { need(inMap(ctx), "An IPsec profile takes its traffic from the tunnel, not from a list"); here(ctx).acl = acl; },
  "crypto.no-match": unset("acl"),
  "crypto.set-ikev2": (ctx, [name]) => set("ikev2Profile", name)(ctx),
  "crypto.no-set-ikev2": unset("ikev2Profile"),
  "crypto.ipsec-profile": (ctx, [name]) => enter(ctx, ["profiles", name]),
  "crypto.no-ipsec-profile": (ctx, [name]) => {
    need(!Object.values(M.interfaces(ctx.model)).some(i => i["openpacketrouter:tunnel"]?.protection === name), `Profile ${name} protects a tunnel: remove the protection first`);
    remove(ctx.model, ["profiles", name], `IPsec profile ${name}`);
  },

  "crypto.proposal": (ctx, [name]) => enter(ctx, ["ikev2", "proposals", name]),
  "crypto.no-proposal": (ctx, [name]) => remove(ctx.model, ["ikev2", "proposals", name], `IKEv2 proposal ${name}`),
  "crypto.ikev2-policy": (ctx, [name]) => enter(ctx, ["ikev2", "policies", name]),
  "crypto.no-ikev2-policy": (ctx, [name]) => remove(ctx.model, ["ikev2", "policies", name], `IKEv2 policy ${name}`),
  "crypto.policy-proposal": (ctx, [name]) => { const p = here(ctx); p.proposals = [...new Set([...(p.proposals || []), name])]; },
  "crypto.no-policy-proposal": (ctx, [name]) => {
    const p = here(ctx); need(p.proposals?.includes(name), `Proposal ${name} is not in this policy`);
    p.proposals = p.proposals.filter(x => x !== name); if (!p.proposals.length) delete p.proposals;
  },
  "crypto.keyring": (ctx, [name]) => enter(ctx, ["ikev2", "keyrings", name]),
  "crypto.no-keyring": (ctx, [name]) => remove(ctx.model, ["ikev2", "keyrings", name], `Keyring ${name}`),
  "crypto.peer-entry": (ctx, [name]) => enter(ctx, [...ctx.s.crypto.path.slice(0, 3), name]),
  "crypto.no-peer-entry": (ctx, [name]) => { const ring = here(ctx); need(Object.hasOwn(ring, name), `There is no peer ${name}`); delete ring[name]; },
  "crypto.address": (ctx, [address, mask]) => { need(mask === undefined || mask === "255.255.255.255", "A peer is one address"); here(ctx).address = address; },
  "crypto.no-address": unset("address"),
  "crypto.pre-shared-key": (ctx, [key]) => set("key", key)(ctx),
  "crypto.no-pre-shared-key": unset("key"),
  "crypto.profile": (ctx, [name]) => enter(ctx, ["ikev2", "profiles", name]),
  "crypto.no-profile": (ctx, [name]) => remove(ctx.model, ["ikev2", "profiles", name], `IKEv2 profile ${name}`),
  "crypto.match-identity": (ctx, [address, mask]) => { need(mask === undefined || mask === "255.255.255.255", "A profile matches one peer address"); here(ctx).remote = address; },
  "crypto.no-match-identity": unset("remote"),
  "crypto.auth-remote": set("authRemote", true),
  "crypto.no-auth-remote": unset("authRemote"),
  "crypto.auth-local": set("authLocal", true),
  "crypto.no-auth-local": unset("authLocal"),
  "crypto.use-keyring": (ctx, [name]) => set("keyring", name)(ctx),
  "crypto.no-use-keyring": unset("keyring"),

  "crypto.apply": (ctx, [name]) => {
    const iface = ctx.s.iface;
    need(iface && !/^(Tunnel|lo|loopback)/i.test(iface), "A crypto map goes on the interface that faces the other site. A tunnel is protected with `tunnel protection ipsec profile`");
    need(get(ctx.model, ["maps", name]), `There is no crypto map named ${name}: create it first (crypto map ${name} 10 ipsec-isakmp)`);
    M.iface(ctx.model, iface)[CRYPTO_MAP] = name;
  },
  "crypto.no-apply": (ctx, [name]) => {
    const i = M.iface(ctx.model, ctx.s.iface);
    need(!name || i[CRYPTO_MAP] === name, `Crypto map ${name} is not on this interface`);
    delete i[CRYPTO_MAP];
  },
};

// ---- the spec ------------------------------------------------------------------------------------------------------

export function loadCrypto(model, crypto) {
  if (!crypto) return;
  const {bind, ...rest} = JSON.parse(JSON.stringify(crypto));
  if (Object.keys(rest).length) M.services(model).crypto = rest;
  for (const [name, map] of Object.entries(bind || {})) M.iface(model, name)[CRYPTO_MAP] = map;
}

export function cryptoSpec(model) {
  const bind = Object.fromEntries(Object.entries(M.interfaces(model)).filter(([, i]) => i[CRYPTO_MAP]).map(([name, i]) => [name, i[CRYPTO_MAP]]));
  const c = {...JSON.parse(JSON.stringify(M.services(model).crypto || {})), ...(Object.keys(bind).length ? {bind} : {})};
  return Object.keys(c).length ? c : null;
}

// ---- the running configuration -------------------------------------------------------------------------------------

const cipherWords = e => e.startsWith("aes-") ? `aes ${e.slice(4)}` : e;
const ikev2Cipher = e => e.startsWith("aes") ? `aes-cbc-${e.slice(4) || 128}` : e;
const transformWords = t => [`esp-${cipherWords(t.encryption)}`, ...(t.integrity ? [`esp-${t.integrity}-hmac`] : [])].join(" ");
const line = (value, text) => value === undefined ? [] : [` ${text(value)}`];
const block = (head, body) => [head, ...body, "!"];
const setLines = e => [...line(e.peer, v => `set peer ${v}`), ...line(e.transformSet, v => `set transform-set ${v}`), ...line(e.ikev2Profile, v => `set ikev2-profile ${v}`), ...line(e.acl, v => `match address ${v}`)];

/** The global crypto lines, in an order that can be typed back in. */
export function cryptoLines(model) {
  const c = M.services(model).crypto;
  if (!c) return [];
  const out = [], each = (o, f) => { for (const [name, value] of Object.entries(o || {})) out.push(...f(name, value)); };
  each(Object.fromEntries(Object.entries(c.isakmp?.policies || {}).sort((a, b) => a[0] - b[0])), (number, p) => block(`crypto isakmp policy ${number}`, [
    ...line(p.encryption, v => `encryption ${cipherWords(v)}`), ...line(p.hash, v => `hash ${v}`), ...line(p.authentication, v => `authentication ${v}`),
    ...line(p.group, v => `group ${v}`), ...line(p.lifetime, v => `lifetime ${v}`)]));
  each(c.isakmp?.keys, (address, key) => [`crypto isakmp key ${key} address ${address}`]);
  const alive = c.isakmp?.keepalive;
  if (alive) out.push(`crypto isakmp keepalive ${alive.seconds}${alive.retry === undefined ? "" : ` ${alive.retry}`}${alive.periodic ? " periodic" : ""}`);
  each(c.ikev2?.proposals, (name, p) => block(`crypto ikev2 proposal ${name}`, [
    ...line(p.encryption, v => `encryption ${ikev2Cipher(v)}`), ...line(p.integrity, v => `integrity ${v}`), ...line(p.group, v => `group ${v}`)]));
  each(c.ikev2?.policies, (name, p) => block(`crypto ikev2 policy ${name}`, (p.proposals || []).map(n => ` proposal ${n}`)));
  each(c.ikev2?.keyrings, (name, ring) => block(`crypto ikev2 keyring ${name}`, Object.entries(ring).flatMap(([peer, x]) => [` peer ${peer}`,
    ...line(x.address, v => ` address ${v}`), ...line(x.key, v => ` pre-shared-key ${v}`), " exit"])));
  each(c.ikev2?.profiles, (name, p) => block(`crypto ikev2 profile ${name}`, [
    ...line(p.remote, v => `match identity remote address ${v} 255.255.255.255`), ...(p.authRemote ? [" authentication remote pre-share"] : []),
    ...(p.authLocal ? [" authentication local pre-share"] : []), ...line(p.keyring, v => `keyring local ${v}`), ...line(p.dpd, d => `dpd ${d.interval} ${d.retry} ${d.mode}`)]));
  each(c.transformSets, (name, t) => block(`crypto ipsec transform-set ${name} ${transformWords(t)}`, t.mode === "transport" ? [" mode transport"] : []));
  each(c.profiles, (name, p) => block(`crypto ipsec profile ${name}`, setLines(p)));
  each(c.maps, (name, entries) => Object.entries(entries).sort((a, b) => a[0] - b[0]).flatMap(([seq, e]) => block(`crypto map ${name} ${seq} ipsec-isakmp`, setLines(e))));
  return out;
}

// ---- show ----------------------------------------------------------------------------------------------------------

const settings = ctx => M.services(ctx.model).crypto || {};
const state = ctx => ctx.state().crypto || {isakmp: [], ikev2: [], ipsec: []};
const policyRows = c => Object.entries(c.isakmp?.policies || {}).sort((a, b) => a[0] - b[0]).map(([number, p]) =>
  ({priority: +number, encryption: "des", hash: "sha", authentication: "rsa-sig", group: 1, lifetime: 86400, ...p}));

export const IPSEC_SHOWS = {
  "show.isakmp-sa": ctx => {
    const rows = state(ctx).isakmp;
    return {json: {isakmp: rows}, text: rows.length ? table(["Destination", "Source", "State", "Conn-id", "Status"], rows.map(r => [r.dst, r.src, r.state, r.connId, r.status])) : "No ISAKMP security associations"};
  },
  "show.ikev2-sa": ctx => {
    const rows = state(ctx).ikev2;
    return {json: {ikev2: rows}, text: rows.length ? table(["Tunnel-id", "Local", "Remote", "State"], rows.map(r => [r.id, r.local, r.remote, r.state])) : "No IKEv2 security associations"};
  },
  "show.ipsec-sa": ctx => {
    const flows = state(ctx).ipsec;
    const text = flows.map(f => [
      `interface: ${f.iface}`,
      `  Crypto map tag: ${f.tag}, local addr ${f.local}`,
      `  local ident (address/prefix, protocol):  ${f.localIdent}, ${f.proto}`,
      `  remote ident (address/prefix, protocol): ${f.remoteIdent}, ${f.proto}`,
      `  current peer ${f.peer}`,
      `  #pkts encaps: ${f.encaps}, #pkts decaps: ${f.decaps}`,
      `  #send errors: ${f.sendErrors}, #recv errors: ${f.recvErrors}`,
      ...(f.sas.length ? f.sas.flatMap(s => [
        `  inbound ESP SPI:  ${engine.spiText(s.spiIn)}`,
        `  outbound ESP SPI: ${engine.spiText(s.spiOut)}`,
        `    transform: ${s.transform}, ${s.mode} mode, ${s.remaining} s of its lifetime left`,
      ]) : ["  No IPsec security association for this traffic"]),
    ].join("\n")).join("\n\n");
    return {json: {ipsec: flows}, text: text || "No crypto map or protected tunnel is in use"};
  },
  "show.isakmp-policy": ctx => {
    const rows = policyRows(settings(ctx));
    return {json: {policies: rows}, text: rows.map(p => [`ISAKMP policy, priority ${p.priority}`, `  encryption: ${p.encryption}`, `  hash: ${p.hash}`,
      `  authentication: ${p.authentication}`, `  Diffie-Hellman group: ${p.group}`, `  lifetime: ${p.lifetime} seconds`].join("\n")).join("\n") || "No ISAKMP policy is configured"};
  },
  "show.transform-set": ctx => {
    const rows = Object.entries(settings(ctx).transformSets || {}).map(([name, t]) => ({name, transforms: transformWords(t), mode: t.mode || "tunnel"}));
    return {json: {transformSets: rows}, text: rows.length ? table(["Transform set", "Transforms", "Mode"], rows.map(r => [r.name, r.transforms, r.mode])) : "No transform set is configured"};
  },
  "show.crypto-map": ctx => {
    const ifs = Object.entries(M.interfaces(ctx.model));
    const rows = Object.entries(settings(ctx).maps || {}).flatMap(([name, entries]) => Object.entries(entries).sort((a, b) => a[0] - b[0]).map(([seq, e]) =>
      ({name, seq: +seq, ...e, interfaces: ifs.filter(([, i]) => i[CRYPTO_MAP] === name).map(([n]) => n)})));
    return {json: {cryptoMaps: rows}, text: rows.map(r => [`Crypto map ${r.name} ${r.seq}`, `  Peer: ${r.peer ?? "not set"}`, `  Transform set: ${r.transformSet ?? "not set"}`,
      `  Access list: ${r.acl ?? "not set"}`, ...(r.ikev2Profile ? [`  IKEv2 profile: ${r.ikev2Profile}`] : []), `  Interfaces using map ${r.name}: ${r.interfaces.join(", ") || "none"}`].join("\n")).join("\n") || "No crypto map is configured"};
  },
};
