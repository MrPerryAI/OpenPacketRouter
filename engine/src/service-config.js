// What a project may hold for the host firewall, the load balancer, the web filter and the web proxy setting.
// serviceProblems(node) returns [[key, message]] for spec.js, one plain message for each setting that is wrong.

import {validTopic, validFilter, COMPARISONS} from "./mqtt.js";

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const SITE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

const isObj = v => v !== null && typeof v === "object" && !Array.isArray(v);
const only = (value, keys) => Object.keys(value).every(k => keys.includes(k));
const oneOf = (value, choices) => value === undefined || choices.includes(value);
const address = v => typeof v === "string" && IPV4.test(v);
const sites = list => Array.isArray(list) && list.every(v => typeof v === "string" && v.length <= 253 && SITE.test(v));

function firewallProblem(n, wall) {
  if (!["host", "server"].includes(n.kind)) return "only a PC or server has this firewall";
  if (!isObj(wall) || typeof wall.enabled !== "boolean" || !only(wall, ["enabled", "incoming", "rules"])) return "the firewall needs \"enabled\": true or false, and may have \"incoming\" and \"rules\"";
  if (!oneOf(wall.incoming, ["allow", "block"])) return "\"incoming\" must be allow or block";
  if (wall.rules === undefined) return null;
  if (!Array.isArray(wall.rules)) return "\"rules\" must be a list";
  for (const [i, r] of wall.rules.entries()) {
    const bad = what => `firewall rule ${i + 1}: ${what}`;
    if (!isObj(r) || !only(r, ["action", "direction", "protocol", "port", "remote"])) return bad("a rule has an action, and may have a direction, protocol, port and remote address");
    if (!["allow", "block"].includes(r.action)) return bad("the action must be allow or block");
    if (!oneOf(r.direction, ["in", "out"])) return bad("the direction must be in or out");
    if (!oneOf(r.protocol, ["tcp", "udp", "icmp"])) return bad("the protocol must be tcp, udp or icmp");
    if (r.port !== undefined && !(Number.isInteger(r.port) && r.port >= 1 && r.port <= 65535)) return bad("the port must be a number from 1 to 65535");
    if (r.port !== undefined && r.protocol === "icmp") return bad("ICMP has no ports");
    if (r.remote !== undefined && !address(r.remote)) return bad("the remote address must be an IPv4 address");
  }
  return null;
}

function balancerProblem(n, config) {
  if (n.kind !== "server") return "only a server can be a load balancer";
  if (!isObj(config) || !only(config, ["pool", "method", "sticky"])) return "a load balancer has a \"pool\", and may have \"method\" and \"sticky\"";
  if (!Array.isArray(config.pool) || !config.pool.length || !config.pool.every(address)) return "the pool must be a list of at least one IPv4 address";
  if (new Set(config.pool).size !== config.pool.length) return "a server is in the pool twice";
  const own = Object.values(n.ifaces || {}).map(v => String(v).split("/")[0]);
  if (config.pool.some(ip => own.includes(ip))) return "the pool cannot include the load balancer's own address";
  if (!oneOf(config.method, ["round", "least"])) return "the method must be round or least";
  return oneOf(config.sticky, [true, false]) ? null : "\"sticky\" must be true or false";
}

function filterProblem(n, filter) {
  if (n.kind !== "server") return "only a server can be a web filter";
  if (!isObj(filter) || !only(filter, ["sites", "categories", "blocked", "start", "end"])) return "a web filter may have \"sites\", \"categories\", \"blocked\", \"start\" and \"end\"";
  if (filter.sites !== undefined && !sites(filter.sites)) return "\"sites\" must be a list of site names like games.example.com";
  if (filter.categories !== undefined && !(isObj(filter.categories) && Object.entries(filter.categories).every(([name, list]) => /^[\w-]{1,32}$/.test(name) && sites(list))))
    return "\"categories\" must give each category name a list of site names";
  if (filter.blocked !== undefined && !(Array.isArray(filter.blocked) && filter.blocked.every(name => typeof name === "string" && Object.hasOwn(filter.categories || {}, name))))
    return "\"blocked\" must be a list of categories that exist";
  if (filter.start === undefined && filter.end === undefined) return null;
  return [filter.start, filter.end].every(t => typeof t === "string" && CLOCK.test(t)) && filter.start !== filter.end ? null
    : "\"start\" and \"end\" must both be given, as two different times like 08:00 and 15:00";
}

const word = v => typeof v === "string" && /^[!-~]{1,64}$/.test(v);
function mqttProblem(n, config) {
  if (!["server", "router"].includes(n.kind)) return "only a server or router can be an MQTT broker";
  if (!isObj(config) || !only(config, ["users", "rules"])) return "a broker may have \"users\" and \"rules\"";
  if (config.users !== undefined && !(isObj(config.users) && Object.entries(config.users).every(([name, password]) => word(name) && word(password))))
    return "\"users\" must give each user name a password, each one word";
  if (config.rules === undefined) return null;
  if (!Array.isArray(config.rules) || config.rules.length > 50) return "\"rules\" must be a list of at most 50 rules";
  for (const [i, r] of config.rules.entries()) {
    const bad = what => `rule ${i + 1}: ${what}`;
    if (!isObj(r) || !only(r, ["topic", "is", "value", "send", "to"])) return bad("a rule has a topic, is, value, send and to");
    if (!validFilter(r.topic)) return bad("the topic to watch has no spaces; + stands for one level and a final # for the rest");
    if (!COMPARISONS.includes(r.is)) return bad(`"is" must be one of ${COMPARISONS.join(" ")}`);
    if (!word(r.value) || !word(r.send)) return bad("the value to compare and the value to send are one word each");
    if (!validTopic(r.to)) return bad("the topic to send to has no spaces, + or #");
  }
  return null;
}

export function serviceProblems(n) {
  const services = isObj(n.services) ? n.services : {}, out = [];
  for (const [key, check] of [["hostFirewall", firewallProblem], ["balancer", balancerProblem], ["filter", filterProblem], ["mqtt", mqttProblem]]) {
    const message = services[key] === undefined ? null : check(n, services[key]);
    if (message) out.push([key, message]);
  }
  const tcp = isObj(services.tcp) ? services.tcp : {};
  for (const [key, port, label] of [["balancer", 80, "load balancer"], ["filter", 8080, "web filter"], ["mqtt", 1883, "MQTT broker"]])
    if (services[key] !== undefined && tcp[port] !== undefined) out.push([key, `the ${label} needs TCP port ${port} to itself: remove the "tcp" service on it`]);
  if (services.webProxy !== undefined && !(["host", "server"].includes(n.kind) && address(services.webProxy)))
    out.push(["webProxy", "the web proxy must be an IPv4 address, on a PC or server"]);
  return out;
}
