// The records a DNS server holds beyond the name-to-address map (services.dns): services.dnsRecords, a list of
// {name, type, value, priority?}. `name` of a PTR record is the address itself; the question on the wire uses its reverse name.
import {ip6ToInt, isIp6} from "./addr6.js";

export const RECORD_TYPES = ["AAAA", "CNAME", "MX", "NS", "PTR", "TXT"];
export const QUERY_TYPES = ["A", ...RECORD_TYPES];
const ZONE_TTL = 3600;
const isIp = s => typeof s === "string" && /^(\d{1,3}\.){3}\d{1,3}$/.test(s) && s.split(".").every(o => +o <= 255);

const clean = name => String(name).toLowerCase().replace(/\.$/, "");
export const dnsName = name => typeof name === "string" && !isIp(name) && /^[A-Za-z0-9_]([A-Za-z0-9._-]*[A-Za-z0-9_])?\.?$/.test(name);

/** The name a reverse lookup asks about: 10.0.0.5 -> 5.0.0.10.in-addr.arpa. */
export function reverseName(address) {
  if (isIp(address)) return `${address.split(".").reverse().join(".")}.in-addr.arpa`;
  return `${ip6ToInt(address).toString(16).padStart(32, "0").split("").reverse().join(".")}.ip6.arpa`;
}
const owner = record => record.type === "PTR" && (isIp(record.name) || isIp6(record.name)) ? reverseName(record.name) : clean(record.name);

/** Everything the server knows about one name, the address map included. */
function recordsFor(services, name) {
  const want = clean(name), out = [];
  for (const [key, address] of Object.entries(services.dns || {}))
    if (clean(key) === want) out.push({type: address.includes(":") ? "AAAA" : "A", value: address});
  for (const r of services.dnsRecords || []) if (owner(r) === want) out.push(r);
  return out;
}

/** The name an address is held under, which answers a reverse lookup that no PTR record does (the first entry wins, as with dnsmasq). */
function holderOf(services, reverse) {
  const held = [...Object.entries(services.dns || {}), ...(services.dnsRecords || []).filter(r => r.type === "AAAA").map(r => [r.name, r.value])];
  const match = held.find(([, address]) => (isIp(address) || isIp6(address)) && reverseName(address) === reverse);
  return match && clean(match[0]);
}

/** Answer one question as the server would: {rcode: "NOERROR"|"NXDOMAIN", answers: [{name, type, ttl, value, priority?}]}. A CNAME is followed. */
export function lookupRecords(services, name, type = "A") {
  const answers = [], seen = new Set();
  let at = clean(name), found = false;
  while (!seen.has(at)) {
    seen.add(at);
    const records = recordsFor(services, at);
    found ||= records.length > 0;
    const alias = records.find(r => r.type === "CNAME");
    if (alias && type !== "CNAME") {
      answers.push({name: at, type: "CNAME", ttl: ZONE_TTL, value: alias.value});
      at = clean(alias.value);
      continue;
    }
    for (const r of records.filter(r => r.type === type).sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0)))
      answers.push({name: at, type, ttl: ZONE_TTL, value: r.value, ...(r.priority !== undefined ? {priority: r.priority} : {})});
    break;
  }
  const holder = type === "PTR" && !found && !answers.length ? holderOf(services, at) : undefined;
  if (holder) { found = true; answers.push({name: at, type, ttl: ZONE_TTL, value: holder}); }
  return {rcode: found ? "NOERROR" : "NXDOMAIN", answers};
}

/** One answer as a line, as the capture shows it. */
export const answerLine = r => `${r.name} ${r.type} ${r.priority !== undefined ? `${r.priority} ` : ""}${r.value}`;

/** What a server sends back for the question {id, q, type}. `a` is the first value of the asked type, or null. */
export function respond(services, query) {
  const type = query.type ?? "A", result = lookupRecords(services, query.q, type);
  return {id: query.id, message: "response", q: query.q, type, rcode: result.rcode,
    a: result.answers.find(r => r.type === type)?.value ?? null, answers: result.answers.map(answerLine), records: result.answers};
}

/** Problems with a services.dnsRecords list, as [index or null, message]. `services` supplies the address map (a CNAME stands alone). */
export function recordProblems(records, services = {}) {
  if (!Array.isArray(records)) return [[null, "dnsRecords is a list of {name, type, value}"]];
  const out = [];
  records.forEach((r, i) => {
    const bad = message => out.push([i, message]);
    if (!r || typeof r !== "object" || Array.isArray(r) || Object.keys(r).some(k => !["name", "type", "value", "priority"].includes(k))) return bad("a record is {name, type, value}, and an MX record also has a priority");
    if (!RECORD_TYPES.includes(r.type)) return bad("a record's type is AAAA, CNAME, MX, NS, PTR or TXT");
    if (r.type === "PTR" ? !(isIp(r.name) || isIp6(r.name)) : !dnsName(r.name)) return bad(r.type === "PTR" ? "a PTR record is for an address" : `"${r.name}" is not a host name`);
    if (r.type === "AAAA" && !isIp6(r.value)) return bad("an AAAA record holds an IPv6 address");
    if (["CNAME", "MX", "NS", "PTR"].includes(r.type) && !dnsName(r.value)) return bad(`a ${r.type} record holds a host name`);
    if (r.type === "TXT" && !(typeof r.value === "string" && r.value.length > 0 && r.value.length <= 255 && !/[\r\n]/.test(r.value))) return bad("a TXT record holds one line of up to 255 characters");
    if (r.type === "MX" ? !(Number.isInteger(r.priority) && r.priority >= 0 && r.priority <= 65535) : r.priority !== undefined) return bad("an MX record, and only an MX record, has a preference from 0 to 65535");
    if (r.type === "CNAME") {
      const others = records.filter(x => x !== r && x && typeof x.name === "string" && clean(x.name) === clean(r.name));
      if (others.length || Object.keys(services.dns || {}).some(k => clean(k) === clean(r.name))) bad(`${r.name} has a CNAME record, so it can have no other record or address`);
    }
  });
  return out;
}
