// Argument types for command definitions ("args": {"PREFIX": "ipv4-prefix"}).
// Each type: {hint, help, test(word, ctx) -> boolean, normalize?(word, ctx) -> value, complete?(ctx) -> [words]}.
// `hint` is what `?` shows in place of the argument; `help` is the default help line for it.

import {addr6, models, logbus, ftp, mail} from "./engine-modules.js";
const {isIp6, isCidr6} = addr6;
// (here and not in tunnel.js, which imports this file)
export const tunnelName = word => { const m = /^(?:tunnel|tun|tu)(\d+)$/i.exec(word); return m ? `Tunnel${+m[1]}` : null; };
export const dialerName = word => { const m = /^(?:dialer|di)(\d{1,3})$/i.exec(word); return m ? `Dialer${+m[1]}` : null; };
const IP_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
export const isIp = s => IP_RE.test(s) && s.split(".").every(o => +o <= 255);
export const ipToInt = s => s.split(".").reduce((a, o) => a * 256 + +o, 0) >>> 0;
export const intToIp = n => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
export const prefixToMask = p => intToIp(p === 0 ? 0 : (0xffffffff << (32 - p)) >>> 0);
export function maskToPrefix(m) {
  if (!isIp(m)) return null;
  const bits = ipToInt(m).toString(2).padStart(32, "0");
  return /^1*0*$/.test(bits) ? (bits.indexOf("0") === -1 ? 32 : bits.indexOf("0")) : null;
}
export const networkOf = (ip, p) => intToIp(p === 0 ? 0 : (ipToInt(ip) & ((0xffffffff << (32 - p)) >>> 0)) >>> 0);
// Keep the written address in the configuration, but match an OSPF network by the bits its wildcard selects.
export function ospfNetworkKey(value) {
  if (!isPrefix(value)) return value;
  const [address, length] = value.split("/");
  return networkOf(address, +length) + "/" + length;
}
export const isPrefix = s => { const [ip, p, ...r] = String(s).split("/"); return !r.length && isIp(ip) && /^\d{1,2}$/.test(p ?? "") && +p <= 32; };

/** "10,20,30-32" -> [10, 20, 30, 31, 32] (sorted, unique), or null. */
export function parseVlanList(s) {
  if (!/^\d+(-\d+)?(,\d+(-\d+)?)*$/.test(s)) return null;
  const out = new Set();
  for (const part of s.split(",")) {
    const [a, b = a] = part.split("-").map(Number);
    if (a < 1 || b > 4094 || a > b || b - a > 4094) return null;
    for (let v = a; v <= b; v++) out.add(v);
  }
  return [...out].sort((x, y) => x - y);
}
/** [10, 20, 21, 22] -> "10,20-22" */
export function formatVlanList(list) {
  const v = [...list].sort((a, b) => a - b), out = [];
  for (let i = 0; i < v.length; i++) {
    let j = i; while (j + 1 < v.length && v[j + 1] === v[j] + 1) j++;
    out.push(j - i >= 2 ? `${v[i]}-${v[j]}` : j === i ? `${v[i]}` : `${v[i]},${v[j]}`); i = j;
  }
  return out.join(",");
}

/** "any", "10.0.0.5", "10.0.0.0/24", each optionally followed by ":80" or ":8000-9100" -> {addr, port} | null. */
export function aclEndpoint(s) {
  const m = /^([^:]+)(?::(\d+(?:-\d+)?))?$/.exec(s.replace(/:(non500-)?isakmp$/i, (_, nat) => nat ? ":4500" : ":500")); if (!m) return null;
  const [, a, p] = m;
  if (a !== "any" && !isIp(a) && !isPrefix(a)) return null;
  let port;
  if (p !== undefined) {
    const [lo, hi = lo] = p.split("-").map(Number);
    if (lo > 65535 || hi > 65535 || lo > hi) return null;
    port = p.includes("-") ? p : +p;
  }
  return {addr: a === "any" ? undefined : a, port};
}

const decimal = (lo, hi) => ({hint: `<${lo}-${hi}>`, help: "Number (decimals allowed)", test: s => /^\d+(\.\d+)?$/.test(s) && +s >= lo && +s <= hi, normalize: s => +s});
const uint = (lo, hi) => ({hint: `<${lo}-${hi}>`, help: "Number", test: s => /^\d+$/.test(s) && +s >= lo && +s <= hi, normalize: s => +s});

/** Interface names: a known port (exact, or a unique prefix of one), or a new name where the device allows it. */
// VLAN interfaces (SVI vlan10) and subinterfaces (eth0.10) may be created by naming them
const VIFNAME_RE = /^(vlan\d+|Po\d+|[A-Za-z][A-Za-z0-9_-]*\.\d+)$/;
const IFNAME_RE = /^[A-Za-z][\w./-]*$/;
// An exact name, a unique prefix, or the short form of a standard name: fa0/1, Gi0/2, g1/0/24, s0/1/0 (see resolvePortName in engine/src/models.js).
const matchPort = (word, ctx) => models.resolvePortName(ctx.ports(), word);

function interfaceName(word, ctx) {
  const lo = /^(?:lo|loopback)(\d+)$/i.exec(word);
  if (lo && +lo[1] <= 2147483647 && ["router", "switch"].includes(ctx.kind)) return "Loopback" + Number(lo[1]);
  if (ctx.kind === "router" && tunnelName(word)) return tunnelName(word);   // a tunnel is made by naming it
  if (ctx.kind === "router" && dialerName(word)) return dialerName(word);   // and so is a dialer
  const svi = ctx.kind === "switch" && /^vlan(\d+)$/i.exec(word);
  if (svi) return +svi[1] >= 1 && +svi[1] <= 4094 ? `vlan${+svi[1]}` : null;
  // port-channel1, po1 and Po1 are one interface of a switch, made by naming it
  const bundle = ctx.kind === "switch" && /^(?:port-channel|po)(\d+)$/i.exec(word);
  if (bundle) return +bundle[1] >= 1 && +bundle[1] <= 64 ? `Po${+bundle[1]}` : null;
  // Resolve the parent before appending the VLAN so .1 cannot match an existing .10.
  if (ctx.kind === "router" && word.includes("/") && word.includes(".")) {
    const sub = /^([^.]+)\.(\d+)$/.exec(word);
    if (!sub || +sub[2] < 1 || +sub[2] > 4094) return null;
    const parent = models.resolvePortName(ctx.ports().filter(p => !p.includes(".")), sub[1]);
    return parent ? `${parent}.${sub[2]}` : null;
  }
  return matchPort(word, ctx) ?? ((ctx.canCreatePorts && IFNAME_RE.test(word)) || VIFNAME_RE.test(word) ? word : null);
}

/**
 * "fa0/1-12", "g0/1-2,fa0/5", "fa0/1-fa0/4" (the session joins `interface range fa0/1 - 12` into one word) -> the full port names, or {error}.
 * A range runs over the LAST number of a name: fa0/1-12 is FastEthernet0/1 to FastEthernet0/12, g1/0/1-4 is GigabitEthernet1/0/1 to 1/0/4.
 */
export function parseRange(word, ctx) {
  const ports = ctx.ports(), out = [];
  const lastNum = n => /^(.*?)(\d+)$/.exec(n);
  for (const item of word.split(",")) {
    if (!item) return {error: "an empty item (a comma with nothing after it)"};
    const single = matchPort(item, ctx);
    if (single) { out.push(single); continue; }
    const cut = item.indexOf("-");
    if (cut <= 0 || cut === item.length - 1) return {error: `no interface ${item}`};
    const a = matchPort(item.slice(0, cut), ctx); if (!a) return {error: `no interface ${item.slice(0, cut)}`};
    const from = lastNum(a); if (!from) return {error: `${a} has no number to range over`};
    const endWord = item.slice(cut + 1);
    let to;
    if (/^\d+$/.test(endWord)) to = +endWord;
    else { const b = matchPort(endWord, ctx); const t = b && lastNum(b); if (!t || t[1] !== from[1]) return {error: `${endWord} is not on the same card as ${a}`}; to = +t[2]; }
    if (to < +from[2]) return {error: `${item}: the range runs backwards`};
    for (let k = +from[2]; k <= to; k++) { const name = from[1] + k; if (!ports.includes(name)) return {error: `no interface ${name}`}; out.push(name); }
  }
  return {ports: [...new Set(out)]};
}

/** The checks of `ip arp inspection validate`, by any beginning of the word. */
const ARP_CHECKS = ["src-mac", "dst-mac", "ip"];
const arpCheck = s => s ? ARP_CHECKS.find(c => c.startsWith(s.toLowerCase())) : undefined;
const DNS_NAME = s => !isIp(s) && !/^[\d.]+$/.test(s) && /^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?\.?$/.test(s);
export const TYPES = {
  "snmp-name": {hint: "NAME|OID", help: "A name such as sysName or ifOperStatus, or an object identifier", test: s => /^[A-Za-z0-9.]+$/.test(s)},
  "log-level": {hint: "LEVEL", help: "Severity: emergencies, alerts, critical, errors, warnings, notifications, informational or debugging (or a number 0-7)", test: s => logbus.levelNumber(s) !== null, normalize: s => logbus.levelNumber(s)},
  "log-level-name": {hint: "LEVEL", help: "Severity name: emergencies, alerts, critical, errors, warnings, notifications, informational or debugging", test: s => !/^\d+$/.test(s) && logbus.levelNumber(s) !== null, normalize: s => logbus.levelNumber(s)},
  "host-or-ipv4": {hint: "HOST|A.B.C.D", help: "Host name (looked up with the name server) or IPv4 address", test: s => isIp(s) || DNS_NAME(s)},
  "dns-name": {hint: "NAME", help: "Host name, like web.lan", test: DNS_NAME},
  "dhcp-target": {hint: "*|A.B.C.D", help: "Every binding (*), or the one for an address", test: s => s === "*" || isIp(s)},
  "ipv4-address": {hint: "A.B.C.D", help: "IPv4 address", test: isIp},
  "ospf-area": {hint: "A.B.C.D|N", help: "OSPF area, as a number or like 0.0.0.1", test: s => isIp(s) || (/^\d+$/.test(s) && +s <= 0xffffffff), normalize: s => isIp(s) ? s : [24, 16, 8, 0].map(b => (+s >>> b) & 255).join(".")},
  "ipv4-mask": {hint: "A.B.C.D", help: "Network mask", test: s => maskToPrefix(s) !== null},
  "ipv4-prefix": {hint: "A.B.C.D/M", help: "IPv4 network and prefix length", test: isPrefix},
  "ipv6-acl-address": {hint: "ADDRESS", help: "IPv6 address, prefix or any", test: s => s === "any" || isIp6(s) || isCidr6(s)},
  "acl-port": {hint: "PORT", help: "Port number or low-high range", test: s => /^\d+(?:-\d+)?$/.test(s) && s.split("-").every(n => +n <= 65535) && (!s.includes("-") || +s.split("-")[0] <= +s.split("-")[1])},
  "ipv6-address": {hint: "X:X::X", help: "IPv6 address", test: isIp6},
  "ipv6-prefix": {hint: "X:X::X/M", help: "IPv6 network and prefix length", test: isCidr6},
  "arp-check": {hint: "src-mac|dst-mac|ip", help: "What to check in each ARP packet", test: s => arpCheck(s) !== undefined, normalize: s => arpCheck(s), complete: () => ARP_CHECKS},
  "qos-kbps": {hint: "<1-10000000>", help: "Number", test: s => /^\d+$/.test(s), normalize: s => +s},   // the range is checked by qos.js, which names it
  "vlan-id": {...uint(1, 4094), help: "VLAN number"},
  "vlan-list": {hint: "VLAN-LIST", help: "VLANs, like 10,20,30-35", test: s => parseVlanList(s) !== null, normalize: parseVlanList},
  "star": {hint: "*", help: "Everything (type *)", test: s => s === "*"},
  "tunnel-name": {hint: "TUNNEL", help: "Tunnel or dialer interface", test: s => !!(tunnelName(s) || dialerName(s)), normalize: s => tunnelName(s) || dialerName(s)},
  "ip-protocol": {hint: "gre|esp|47|50", help: "gre (47) or esp (50)", test: s => /^(gre|esp|47|50)$/i.test(s), normalize: s => ({47: "gre", 50: "esp"})[s] ?? s.toLowerCase()},
  "dscp-list": {hint: "DSCP...", help: "DSCP values, such as ef cs3", test: s => /^[A-Za-z0-9]+$/.test(s), rest: true},
  "word-or-number": {hint: "DSCP", help: "A number 0-63, or a name such as ef", test: s => /^[A-Za-z0-9]+$/.test(s)},
  "police-options": {hint: "BPS [BURST]", help: "Rate in bit/s, then an optional burst in bytes", test: () => true, rest: true},
  "ping-options": {hint: "OPTIONS", help: "repeat COUNT, size BYTES, source ADDRESS|INTERFACE, df-bit, in any order", test: () => true, rest: true},
  "rest": {hint: "TEXT", help: "Text through the end of the command", test: () => true, rest: true},
  "line-text": {hint: "TEXT", help: "Text through the end of the command", test: () => true, rest: true, literal: true},
  "acl-standard": {hint: "<1-99>", help: "Standard access list number", test: s => /^[1-9]\d?$/.test(s)},
  "acl-extended": {hint: "<100-199>", help: "Extended access list number", test: s => /^1\d\d$/.test(s)},
  "acl-number": {hint: "<1-199>", help: "Numbered access list", test: s => /^(?:[1-9]\d?|1\d\d)$/.test(s)},
  "acl-match": {hint: "SOURCE DESTINATION", help: "Who the rule matches", test: () => true, rest: true},
  "acl-source": {hint: "SOURCE", help: "any, host ADDRESS or ADDRESS WILDCARD", test: () => true, rest: true},
  "month-name": {hint: "MONTH", help: "English month name or abbreviation", test: s => /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*$/i.test(s)},
  "config-register": {hint: "VALUE", help: "0x2102 or 0x2142", test: s => /^0x[0-9a-f]{1,4}$/i.test(s), normalize: s => s.toLowerCase()},
  "dns-preference": {hint: "PREFERENCE", help: "0 to 65535", test: s => /^\d{1,5}$/.test(s) && +s <= 65535},
  "dns-record-name": {hint: "NAME|ADDRESS", help: "Host name, or the address a PTR record is for", test: s => DNS_NAME(s) || isIp(s) || isIp6(s)},
  "nslookup-type": {hint: "-type=TYPE", help: "The record to ask for: a, aaaa, cname, mx, ns, ptr or txt", test: s => /^-(type|q|querytype)=(a|aaaa|cname|mx|ns|ptr|txt)$/i.test(s), normalize: s => s.slice(s.indexOf("=") + 1).toUpperCase()},
  "nslookup-name": {hint: "NAME|ADDRESS", help: "Host name, or an address to look up in reverse", test: s => DNS_NAME(s) || isIp(s) || isIp6(s)},
  "zone-name": {hint: "ZONE", help: "Zone name: lower-case letters, digits and -, starting with a letter", test: s => /^[a-z][a-z0-9-]{0,31}$/i.test(s), normalize: s => s.toLowerCase()},
  "site-name": {hint: "SITE", help: "Site name, like games.example.com", test: s => /^[\w.:\/-]+$/.test(s)},   // the command says what is wrong with it
  "word": {hint: "WORD", help: "Name", test: s => /^[A-Za-z][\w.-]*$/.test(s)},
  "acl-name": {hint: "ACL", help: "Access list name or number", test: s => /^[a-z0-9][\w.-]*$/i.test(s)},
  "credential": {hint: "WORD", help: "One printable word", allowKeywordAtEnd: true, test: s => /^[!-~]{1,128}$/.test(s)},
  "digest": {hint: "HEX", help: "Saved credential digest", test: s => /^[a-f0-9]{64}$/.test(s)},
  "obfuscated": {hint: "HEX", help: "Saved password bytes", test: s => /^(?:[a-f0-9]{2}){1,128}$/.test(s)},
  "host-name": {hint: "HOST", help: "IPv4 address or host name", test: s => /^[a-z0-9][a-z0-9.-]*$/i.test(s)},
  "ftp-user": {hint: "USER", help: "FTP account name", test: ftp.ftpUser},
  "ftp-rights": {hint: "read,write,delete,rename,list|all|none", help: "What the account may do", normalize: s => s.toLowerCase(),
    test: s => { const words = s.toLowerCase().split(","); return ["all", "none"].includes(s.toLowerCase()) || (new Set(words).size === words.length && words.every(w => ftp.FTP_RIGHTS.includes(w))); }},
  "ftp-mode": {hint: "active|passive", help: "Who opens the data connection", test: s => ["active", "passive"].includes(s.toLowerCase()), normalize: s => s.toLowerCase()},
  "mail-address": {hint: "USER@DOMAIN", help: "Mailbox address", test: mail.mailAddress},
  "tftp-url": {hint: "tftp://ADDRESS/NAME", help: "TFTP server address and file name", test: s => /^tftp:\/\/[^/]+\/[^/]+$/i.test(s)},
  "file-name": {hint: "NAME", help: "File name", test: s => /^[A-Za-z0-9._-]{1,255}$/.test(s) && s !== "." && s !== ".."},
  "file-data": {hint: "DATA", help: "URL-encoded JSON file contents", test: s => /^\S+$/.test(s)},
  "flash-path": {hint: "flash:NAME", help: "File in flash", test: s => /^flash:\/?[A-Za-z0-9._-]{1,255}$/i.test(s), normalize: s => s.replace(/^(flash:)\//i, "$1")},
  "usb-path": {hint: "usb0:NAME", help: "File on a USB drive", test: s => /^usb(flash)?\d:/i.test(s)},
  // a pool may be called "a" or "info": a word that only abbreviates address or information is still a name
  "dhcp6-pool": {hint: "NAME", help: "DHCPv6 pool name", allowKeywordAtEnd: true, test: s => !/^(address|information)$/i.test(s) && TYPES.word.test(s)},
  "snapshot": {hint: "DATA", help: "Encoded startup snapshot", test: s => s === "none" || /^(?:[a-f0-9]{2})+$/.test(s)},
  "banner": {hint: "DELIM TEXT DELIM", help: "Text between two copies of a character you choose, over as many lines as you need", tail: true, test: s => s.length >= 1},
  "clock-time": {hint: "HH:MM:SS", help: "Time in UTC", test: s => /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(s)},
  "hour-minute": {hint: "HH:MM", help: "Time of day", test: s => /^([01]\d|2[0-3]):[0-5]\d$/.test(s)},
  "wall-protocol": {hint: "tcp|udp|icmp|any", help: "Protocol", test: s => ["tcp", "udp", "icmp", "any"].includes(s.toLowerCase()), normalize: s => s.toLowerCase()},
  "mqtt-topic": {hint: "TOPIC", help: "A topic such as home/lamp1/set: no spaces, + or #", test: s => /^[^\s+#]{1,128}$/.test(s)},
  "mqtt-filter": {hint: "TOPIC", help: "A topic, where + stands for one level and a final # for the rest", test: s => s.length <= 128 && s.split("/").every((level, i, all) => level === "+" || (level === "#" && i === all.length - 1) || /^[^\s+#]*$/.test(level))},
  "comparison": {hint: "=|!=|<|<=|>|>=", help: "How to compare", test: s => ["=", "!=", "<", "<=", ">", ">="].includes(s)},
  "degrees": {hint: "DEGREES", help: "Degrees Celsius, -40 to 125", test: s => /^-?\d{1,3}(\.\d)?$/.test(s) && +s >= -40 && +s <= 125},
  "web-url": {hint: "URL", help: "Site name or address, with an optional port and path", test: s => /^(https?:\/\/)?[A-Za-z0-9._-]+(:\d{1,5})?(\/\S*)?$/i.test(s)},
  "hostname": {hint: "WORD", help: "Device name", test: s => /^[A-Za-z][\w-]*$/.test(s)},
  "rate": {hint: "RATE", help: "Rate, like 1mbit, 500kbit or 1gbit", test: s => /^\d+(\.\d+)?(bit|kbit|mbit|gbit)$/i.test(s), normalize: s => s.toLowerCase()},
  "phone-number": {hint: "DIGITS", help: "Phone number: up to 16 digits", test: s => /^\d{1,16}$/.test(s)},
  "button-map": {hint: "1:N", help: "Button and ephone-dn, like 1:1", test: s => /^\d+[a-z:]\d+(,\d+)*$/i.test(s)},
  "mac-dotted": {hint: "HHHH.HHHH.HHHH", help: "MAC address, like 0000.0c11.2233 (aa:bb:cc:dd:ee:ff is accepted too)", test: s => /^[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}$/i.test(s) || /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(s),
    normalize: s => { const h = s.toLowerCase().replace(/[.:]/g, ""); return h.match(/../g).join(":"); }},
  "mac": {hint: "H:H:H:H:H:H", help: "MAC address (also written HHHH.HHHH.HHHH)", test: s => /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$|^([0-9a-f]{4}\.){2}[0-9a-f]{4}$/i.test(s), normalize: s => s.toLowerCase().replace(/[^0-9a-f]/g, "").replace(/..(?=.)/g, "$&:")},
  "ifname": {
    hint: "IFNAME", help: "Interface name",
    test: (s, ctx) => interfaceName(s, ctx) !== null,
    normalize: interfaceName,
    complete: ctx => ctx.ports(),
  },
  "ifrange": {
    hint: "RANGE", help: "Interfaces: fa0/1 - 12, or g0/1 - 2, fa0/5",
    test: (s, ctx) => !!parseRange(s, ctx).ports,
    normalize: (s, ctx) => parseRange(s, ctx).ports,
    complete: ctx => ctx.ports(),
  },
  "acl-endpoint": {hint: "any|HOST|PREFIX[:PORT]", help: "who: any, one address, or a prefix; tcp/udp may add :PORT or :LOW-HIGH", test: s => aclEndpoint(s) !== null},
  "wireless-text": {
    hint: "TEXT", help: "Use double quotes if the text contains spaces", allowKeywordAtEnd: true,
    test: s => { if (!s.startsWith('"')) return !s.includes('"'); try { return typeof JSON.parse(s) === "string"; } catch { return false; } },
    normalize: s => s.startsWith('"') ? JSON.parse(s) : s,
  },
  "wireless-number": {hint: "NUMBER", help: "A number in metres", test: s => /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(s) && Number.isFinite(+s), normalize: Number},
  "port-list": {hint: "PORTS", help: "TCP ports, like 22,80,1000-1024 (at most 4096)", test: s => /^\d{1,5}(-\d{1,5})?(,\d{1,5}(-\d{1,5})?)*$/.test(s) && s.split(",").every(p => { const [lo, hi = lo] = p.split("-").map(Number); return lo >= 1 && hi <= 65535 && lo <= hi && hi - lo < 4096; })},
  "port": {...uint(1, 65535), help: "Port number"},
  "http-path": {hint: "/PATH", help: "URL path, like /about", test: s => /^\/[^\s%]*$/.test(s)},
  "page-text": {hint: "TEXT", help: "Page text in one word: write spaces as %20 and line breaks as %0A", test: s => { try { decodeURIComponent(s); return s.length > 0; } catch { return false; } }},
  "bit": {...uint(0, 1), help: "0 or 1"},
  "millis": {...decimal(0, 60000), help: "Milliseconds (decimals allowed)"},
  "seconds": {...uint(1, 31536000), help: "Seconds"},
  "bytes": {...uint(1, 1e9), help: "Bytes"},
};
// "uint:LOW-HIGH" is built on demand.
export function typeOf(name) {
  if (TYPES[name]) return TYPES[name];
  const m = /^uint:(\d+)-(\d+)$/.exec(name);
  if (m) return (TYPES[name] = uint(+m[1], +m[2]));
  const d = /^decimal:(\d+)-(\d+)$/.exec(name);
  if (d) return (TYPES[name] = decimal(+d[1], +d[2]));
  return null;
}
