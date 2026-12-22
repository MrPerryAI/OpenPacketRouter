// Shared parsing and rendering for classic CLI forms.
import {intToIp, ipToInt, isIp, maskToPrefix, networkOf, prefixToMask} from "./types.js";

export function wildcardPrefix(address, wildcard) {
  const length = maskToPrefix(intToIp(~ipToInt(wildcard)));
  if (length === null) throw new Error(`Wildcard ${wildcard} must be the inverse of a contiguous IPv4 mask`);
  return `${networkOf(address, length)}/${length}`;
}

function endpoint(words, role) {
  const word = words.shift();
  if (word?.toLowerCase() === "any") return {};
  if (word?.toLowerCase() === "host") {
    const address = words.shift();
    if (address && isIp(address)) return {address};
  } else if (word && isIp(word)) {
    const wildcard = words.shift();
    if (wildcard && isIp(wildcard)) {
      const prefix = wildcardPrefix(word, wildcard);
      if (prefix.endsWith("/0")) return {};
      return {address: prefix.endsWith("/32") ? prefix.split("/")[0] : prefix};
    }
  }
  throw new Error(`Expected ${role} as any, host ADDRESS, or ADDRESS WILDCARD`);
}

// the port names a filter in front of a VPN is written with
const PORT_NAMES = {isakmp: "500", "non500-isakmp": "4500"};

function portMatch(words, proto) {
  const op = words[0]?.toLowerCase();
  if (!["eq", "gt", "lt", "range"].includes(op)) return;
  words.shift();
  if (!["tcp", "udp"].includes(proto)) throw new Error("Port operators require TCP or UDP");
  const read = () => {
    const word = words.shift(), value = PORT_NAMES[word?.toLowerCase()] ?? word;
    if (!/^\d+$/.test(value ?? "") || +value > 65535) throw new Error("Expected a port number from 0 to 65535");
    return +value;
  };
  const port = read();
  if (op === "eq") return port;
  const [lo, hi] = op === "gt" ? [port + 1, 65535] : op === "lt" ? [0, port - 1] : [port, read()];
  if (lo > hi) throw new Error("This port operator matches no ports");
  return `${lo}-${hi}`;
}

export function extendedRule(action, proto, match) {
  const words = match.split(" ");
  const src = endpoint(words, "source").address, sport = portMatch(words, proto);
  const dst = endpoint(words, "destination").address, dport = portMatch(words, proto);
  if (words.length) throw new Error(`Unexpected access-list argument "${words[0]}"`);
  return {action, ...(proto !== "ip" ? {proto} : {}), ...(src ? {src} : {}), ...(dst ? {dst} : {}),
    ...(sport !== undefined ? {sport} : {}), ...(dport !== undefined ? {dport} : {})};
}

export function numberedRuleText(name, r) {
  if (r.remark !== undefined) return `remark ${r.remark}`;
  const address = value => {
    if (!value || value === "any") return "any";
    const [ip, length] = value.split("/");
    return length === undefined ? `host ${ip}` : `${ip} ${intToIp(~ipToInt(prefixToMask(+length)))}`;
  };
  const port = value => typeof value === "number" ? ` eq ${value}` : value ? ` range ${value.replace("-", " ")}` : "";
  if (+name < 100) return `${r.action} ${address(r.src)}`;
  return `${r.action} ${r.proto ?? "ip"} ${address(r.src)}${port(r.sport)} ${address(r.dst)}${port(r.dport)}`;
}
