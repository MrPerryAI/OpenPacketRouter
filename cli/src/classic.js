// Shared parsing and rendering for classic CLI forms.
import {aclEndpoint, intToIp, ipToInt, isIp, maskToPrefix, networkOf, prefixToMask} from "./types.js";

export function wildcardPrefix(address, wildcard) {
  const length = maskToPrefix(intToIp(~ipToInt(wildcard)));
  if (length === null) throw new Error(`Wildcard ${wildcard} must be the inverse of a contiguous IPv4 mask`);
  return `${networkOf(address, length)}/${length}`;
}

// The names IOS accepts in place of a port number. `echo` and a few others are the same number for TCP and UDP.
const COMMON_PORTS = {echo: 7, discard: 9, "pim-auto-rp": 496, sunrpc: 111, tacacs: 49, talk: 517};
export const PORT_NAMES = {
  tcp: {...COMMON_PORTS, daytime: 13, chargen: 19, "ftp-data": 20, ftp: 21, telnet: 23, smtp: 25, time: 37, whois: 43, domain: 53, gopher: 70, finger: 79, www: 80,
    pop2: 109, pop3: 110, ident: 113, nntp: 119, bgp: 179, irc: 194, exec: 512, login: 513, cmd: 514, lpd: 515, uucp: 540, klogin: 543, kshell: 544},
  udp: {...COMMON_PORTS, time: 37, domain: 53, bootps: 67, bootpc: 68, tftp: 69, ntp: 123, "netbios-ns": 137, "netbios-dgm": 138, "netbios-ss": 139, snmp: 161,
    snmptrap: 162, xdmcp: 177, dnsix: 195, "mobile-ip": 434, isakmp: 500, biff: 512, who: 513, syslog: 514, rip: 520, "non500-isakmp": 4500},
};
// the two a filter in front of a VPN is often written with, on either protocol
for (const proto of ["tcp", "udp"]) Object.assign(PORT_NAMES[proto], {isakmp: 500, "non500-isakmp": 4500});

// ICMP messages a rule can name: [type] or [type, code].
export const ICMP_NAMES = {"echo-reply": [0], unreachable: [3], "net-unreachable": [3, 0], "host-unreachable": [3, 1], "protocol-unreachable": [3, 2], "port-unreachable": [3, 3],
  "packet-too-big": [3, 4], "administratively-prohibited": [3, 13], redirect: [5], echo: [8], "time-exceeded": [11], "ttl-exceeded": [11, 0], "parameter-problem": [12],
  "timestamp-request": [13], "timestamp-reply": [14]};

const PROTOCOLS = {ip: "ip", icmp: "icmp", tcp: "tcp", udp: "udp", gre: "gre", 47: "gre", esp: "esp", 50: "esp"};
const isLength = s => /^\d{1,2}$/.test(s) && +s <= 32;
const isWildcard = word => maskToPrefix(intToIp(~ipToInt(word))) !== null;

/** One source or destination: any, host A, A WILDCARD, A/LENGTH or a bare address; the last three may end in :PORT (the older form). */
function endpoint(words, role) {
  const usage = `Expected ${role} as any, host ADDRESS, or ADDRESS WILDCARD`;
  const word = words.shift();
  if (word === undefined) throw new Error(usage);
  if (word.toLowerCase() === "host") {
    const address = words.shift();
    if (!address || !isIp(address)) throw new Error(usage);
    return {address};
  }
  const [, base, suffix] = /^([^:]+)(?::(.+))?$/.exec(word) || [];
  let port;
  if (suffix !== undefined) {
    const found = aclEndpoint(`any:${suffix}`);
    if (!found) throw new Error(`Expected a port number from 0 to 65535 after ":"`);
    port = found.port;
  }
  if (base?.toLowerCase() === "any") return {port};
  const [ip, length, ...more] = (base ?? "").split("/");
  if (!isIp(ip) || more.length || (length !== undefined && !isLength(length))) throw new Error(usage);
  if (length !== undefined) return {address: +length === 0 ? undefined : +length === 32 ? ip : `${ip}/${+length}`, port};
  const next = words[0];
  if (suffix === undefined && next !== undefined && isIp(next)) {
    if (next.startsWith("255.") && !isWildcard(next)) throw new Error("Use a wildcard after the address, such as 0.0.0.255 for a /24 network.");
    if (isWildcard(next)) {
      words.shift();
      const prefix = wildcardPrefix(ip, next);
      return {address: prefix.endsWith("/0") ? undefined : prefix.endsWith("/32") ? prefix.split("/")[0] : prefix};
    }
    if (next.startsWith("0.")) wildcardPrefix(ip, next);   // a wildcard with holes in it: say so
  }
  return {address: ip, port};
}

function portMatch(words, proto) {
  const op = words[0]?.toLowerCase();
  if (op === "neq") throw new Error("neq is not modelled: use permit and deny lines with eq, gt, lt or range instead");
  if (!["eq", "gt", "lt", "range"].includes(op)) return;
  words.shift();
  if (!["tcp", "udp"].includes(proto)) throw new Error("Port operators require TCP or UDP");
  const value = word => PORT_NAMES[proto][word?.toLowerCase()] ?? (/^\d+$/.test(word ?? "") && +word <= 65535 ? +word : undefined);
  const read = () => {
    const word = words.shift(), port = value(word);
    if (port === undefined) throw new Error(`Expected a port number from 0 to 65535 or a ${proto.toUpperCase()} port name${word === undefined ? "" : `, not "${word}"`}`);
    return port;
  };
  const port = read();
  if (op === "eq") {
    if (value(words[0]) !== undefined) throw new Error("Only one port per rule is modelled: write one rule for each port");
    return port;
  }
  const [lo, hi] = op === "gt" ? [port + 1, 65535] : op === "lt" ? [0, port - 1] : [port, read()];
  if (lo > hi) throw new Error("This port operator matches no ports");
  return `${lo}-${hi}`;
}

/** What may follow the destination: established, an ICMP message, log. */
function ruleOptions(words, proto) {
  const out = {};
  while (words.length) {
    const word = words.shift(), low = word.toLowerCase();
    const icmp = proto === "icmp" && out.icmpType === undefined;
    if (low === "log" && !out.log) out.log = true;
    else if (low === "established" && proto === "tcp") out.established = true;
    else if (icmp && Object.hasOwn(ICMP_NAMES, low)) {
      const [type, code] = ICMP_NAMES[low];
      out.icmpType = type; if (code !== undefined) out.icmpCode = code;
    } else if (icmp && (low === "type" ? /^\d+$/.test(words[0] ?? "") : /^\d+$/.test(word))) {
      out.icmpType = +(low === "type" ? words.shift() : word);
      if (/^\d+$/.test(words[0] ?? "")) out.icmpCode = +words.shift();
      if (out.icmpType > 255 || out.icmpCode > 255) throw new Error("ICMP types and codes run from 0 to 255");
    } else throw new Error(`"${word}" is not modelled here. After the destination a rule can have ${proto === "tcp" ? "established and " : proto === "icmp" ? "an ICMP message name or type and " : ""}log`);
  }
  return out;
}

const ordered = r => Object.fromEntries(["action", "proto", "src", "dst", "sport", "dport", "icmpType", "icmpCode", "established", "log"].filter(k => r[k] !== undefined).map(k => [k, r[k]]));

/** The part of an extended rule after "permit PROTOCOL": source [port] destination [port] [options]. */
export function extendedRule(action, proto, match) {
  const words = match.trim().split(/\s+/);
  const src = endpoint(words, "source"), sport = portMatch(words, proto) ?? src.port;
  const dst = endpoint(words, "destination"), dport = portMatch(words, proto) ?? dst.port;
  if (!["tcp", "udp"].includes(proto) && (sport !== undefined || dport !== undefined)) throw new Error("Ports only work with tcp and udp");
  return ordered({action, proto: proto === "ip" ? undefined : proto, src: src.address, dst: dst.address, sport, dport, ...ruleOptions(words, proto)});
}

/** The part of a standard rule after "permit": the source address, then log if wanted. */
export function standardRule(action, match) {
  const words = match.trim().split(/\s+/);
  const src = endpoint(words, "source");
  if (src.port !== undefined) throw new Error("A standard access list matches source addresses only, not ports");
  const log = words[0]?.toLowerCase() === "log" ? !!words.shift() : undefined;
  if (words.length) throw new Error(`A standard access list matches the source address only: "${words[0]}" does not belong here`);
  return ordered({action, src: src.address, log});
}

/** A standard list typed at a console takes IOS's forms only. Files saved earlier may hold "permit ip SOURCE any" or a
 *  "/length" source, which standardRule and listRule still read. `badWord` is where the console puts its ^ marker. */
export function refuseOldStandard(match) {
  const word = match.trim().split(/\s+/)[0];
  if (PROTOCOLS[word.toLowerCase()] || word.includes("/"))
    throw Object.assign(new Error("a standard access list takes only the source: any, host ADDRESS or ADDRESS WILDCARD"), {badWord: word});
}

/** A rule typed inside a list: "tcp any host 10.0.0.2 eq www" after permit or deny, or just a source in a standard list. */
export function listRule(action, match, standard) {
  const words = match.trim().split(/\s+/), proto = PROTOCOLS[words[0].toLowerCase()];
  if (standard) {
    if (!proto) return standardRule(action, match);
    // the form older files have: permit ip SOURCE any
    const rule = proto === "ip" && words.length > 1 ? extendedRule(action, proto, words.slice(1).join(" ")) : null;
    if (rule && rule.dst === undefined) return rule;
    throw new Error("This is a standard list: it matches the source address only (permit host ADDRESS, permit ADDRESS WILDCARD, permit any)");
  }
  if (/^(ospf|eigrp|igmp|ahp|pim)$/i.test(words[0])) throw new Error("That protocol cannot be matched here: a rule can name ip, icmp, tcp, udp, gre or esp.");
  if (!proto) throw new Error("This is an extended list: name the protocol first (ip, icmp, tcp, udp, gre or esp)");
  return extendedRule(action, proto, words.slice(1).join(" "));
}

/** A rule as IOS writes it. `standard` lists name the source only. */
export function iosRuleText(r, standard = false) {
  const address = value => {
    if (!value || value === "any") return "any";
    const [ip, length] = value.split("/");
    return length === undefined || +length === 32 ? `host ${ip}` : `${ip} ${intToIp(~ipToInt(prefixToMask(+length)))}`;
  };
  const port = value => {
    if (value === undefined) return "";
    if (typeof value === "number") return ` eq ${value}`;
    const [low, high] = value.split("-").map(Number);
    if (!low && high < 65535) return ` lt ${high + 1}`;
    if (low && high === 65535) return ` gt ${low - 1}`;
    return ` range ${low} ${high}`;
  };
  const message = () => {
    if (r.icmpType === undefined) return "";
    const name = Object.entries(ICMP_NAMES).find(([, [type, code]]) => type === r.icmpType && code === r.icmpCode)?.[0];
    return ` ${name ?? r.icmpType + (r.icmpCode === undefined ? "" : " " + r.icmpCode)}`;
  };
  const tail = `${r.log ? " log" : ""}`;
  if (standard) return `${r.action} ${address(r.src)}${tail}`;
  return `${r.action} ${r.proto ?? "ip"} ${address(r.src)}${port(r.sport)} ${address(r.dst)}${port(r.dport)}${message()}${r.established ? " established" : ""}${tail}`;
}

export function numberedRuleText(name, r) {
  return r.remark !== undefined ? `remark ${r.remark}` : iosRuleText(r, +name < 100);
}

/** Is the list a standard one: a number below 100, or a name made with `ip access-list standard`. */
export const isStandardList = (acl, name) => /^\d+$/.test(name) ? +name < 100 : !!acl?.standard?.includes(name);
