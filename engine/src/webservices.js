// The web services a server can put in front of others, both built on the simulator's own TCP (tcp.js):
//   - a load balancer (services.balancer: {pool: [address], method: "round" | "least", sticky}) on TCP 80. The server's own address is
//     the address clients use. It answers each client on one connection and fetches the page from a web server in the pool on a second.
//     Every HEALTH_SECONDS it fetches / from each of them: one that does not answer gets no clients until it does
//     again. Any answer counts, an error page too.
//   - a web filter (services.filter: {sites, categories, blocked, start, end}), a web proxy on TCP 8080 that refuses listed sites.
// It is a service of a server, not a device of its own, because it needs only what a server already has: an address, a TCP stack
// and the Services tab. The balancer and the filter carry plain HTTP only, not HTTPS. A teaching model, not compared with a real product.

import {tcpRequest, sendData, closeConn, PROXY_PORT} from "./tcp.js";
import {udpRequest} from "./apps.js";
import {deviceTime} from "./device-clock.js";

export const HEALTH_SECONDS = 5;
const HEALTH_TIMEOUT = 2, FORWARD_TIMEOUT = 2, PROXY_TIMEOUT = 4, LOG_LIMIT = 200;
const REASONS = {200: "OK", 400: "Bad Request", 403: "Forbidden", 404: "Not Found", 502: "Bad Gateway", 503: "Service Unavailable"};
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** True when one of these services answers on the port. */
export const webListener = (node, port) => !!((port === 80 && node.services.balancer) || (port === PROXY_PORT && node.services.filter));

/** A request that arrived on a web service's port. False when neither service answers there. */
export function serveWeb(conn, request) {
  const {node, lport} = conn;
  if (!webListener(node, lport)) return false;
  const path = request.split(" ")[1] || "/";
  const header = name => new RegExp(`^${name}: ([^\\r\\n]*)`, "im").exec(request)?.[1];
  const via = header("Via"), host = header("Host") || conn.laddr;
  // Each service adds its name to the Via header, so a request that comes round again is recognised.
  if (via?.split(", ").includes(`1.0 ${node.name}`)) reply(conn, 503, "This request came back to where it started. Check the pool and proxy addresses for a loop.");
  else {
    const onward = [via, `1.0 ${node.name}`].filter(Boolean).join(", ");
    if (lport === PROXY_PORT) proxy(conn, path, onward);
    else node.balancer.forward(conn, path, host, onward);
  }
  return true;
}

function reply(conn, status, body) {
  if (conn.dead) return;   // the client gave up
  const wire = `HTTP/1.0 ${status} ${REASONS[status] || ""}\r\nContent-Type: text/plain\r\nContent-Length: ${body.length}\r\n\r\n${body}`;
  sendData(conn, wire.length, wire);
  closeConn(conn);
}

/** GET a page over a new connection; `done(result)` is called once. It never runs the clock: it is called while a segment is being handled. */
function fetchPage(node, address, port, path, host, via, timeout, done) {
  const result = tcpRequest(node.net, node.name, address, port, {http: path, host, via, direct: true, body: true, timeout, later: done});
  if (!result.pending) done(result);
}

export class Balancer {
  constructor(node) {
    this.node = node;
    this.known = new Map();     // address -> {address, healthy: null (not checked yet) | true | false, seen (what the last test got), active, total}
    this.clients = new Map();   // client address -> server address (sticky clients)
    this.next = 0;              // where the rotation stands in the pool
    this.settings = JSON.stringify(node.services.balancer);
  }
  get config() { return this.node.services.balancer; }
  /** The pool as it is configured now, with what is known about each server. */
  members() {
    const pool = this.config?.pool || [];
    for (const address of this.known.keys()) if (!pool.includes(address)) this.known.delete(address);
    return pool.map(address => {
      if (!this.known.has(address)) this.known.set(address, {address, healthy: null, active: 0, total: 0});
      return this.known.get(address);
    });
  }
  start() { this.node.net._after(1, () => this.check(), true); }
  check() {
    if (this.retired) return;
    for (const member of this.members()) {
      fetchPage(this.node, member.address, 80, "/", member.address, `1.0 ${this.node.name}`, HEALTH_TIMEOUT, r => this.mark(member, r));
    }
    this.node.net._after(HEALTH_SECONDS, () => this.check(), true);
  }
  /** Note what a request to a server got: up with any answer, down with none. */
  mark(member, result) {
    if (this.retired) return;
    const healthy = !!result.status;
    member.seen = healthy ? `answered ${result.status}` : /refused/.test(result.error) ? "refused the connection" : "no answer";
    if (member.healthy === healthy) return;
    member.healthy = healthy;
    this.node.log("balancer", `${member.address} is ${healthy ? "up" : "down"}: ${member.seen}`);
  }
  /** The server for a new request, or null. A server not checked yet counts as usable. */
  choose(client, tried) {
    const pool = this.members(), usable = m => m.healthy !== false && !tried.has(m.address);
    const kept = this.config.sticky && pool.find(m => m.address === this.clients.get(client) && usable(m));
    if (kept) return kept;
    const at = this.next % pool.length;
    const inTurn = [...pool.slice(at), ...pool.slice(0, at)].filter(usable);
    if (!inTurn.length) return null;
    const chosen = this.config.method === "least" ? inTurn.reduce((best, m) => m.active < best.active ? m : best) : inTurn[0];
    this.next = pool.indexOf(chosen) + 1;
    return chosen;
  }
  forward(conn, path, host, via) {
    const tried = new Set();
    const attempt = () => {
      const member = this.config && this.choose(conn.raddr, tried);
      if (!member) return reply(conn, 503, "No web server is available.");
      tried.add(member.address);
      if (this.config.sticky) this.clients.set(conn.raddr, member.address);
      member.active++;
      fetchPage(this.node, member.address, 80, path, host, via, FORWARD_TIMEOUT, result => {
        member.active--;
        if (!result.status) { this.mark(member, result); return attempt(); }   // it did not answer: try another
        member.total++;
        reply(conn, result.status, result.body);
      });
    };
    attempt();
  }
}

/** Keep the node's balancer in step with its settings after they change. A balancer that stays keeps its counts and health;
 *  new settings start the rotation and the sticky memory afresh, as on a new one. */
export function syncBalancer(node) {
  const balancer = node.balancer, settings = JSON.stringify(node.services.balancer);
  if (balancer && settings && settings !== balancer.settings) {
    Object.assign(balancer, {settings, next: 0});
    balancer.clients.clear();
  }
  if (node.services.balancer && !node.balancer) {
    node.balancer = new Balancer(node);
    if (node.net.started) node.net._forDevice(node, () => node.balancer.start());
  } else if (!node.services.balancer && node.balancer) {
    node.balancer.retired = true;
    node.balancer = null;
  }
}

/** Why the filter refuses a site at this time of the server's clock, or null when it lets it through. */
export function blockReason(filter, site, time) {
  if (filter.start !== undefined) {
    const minutes = text => +text.slice(0, 2) * 60 + +text.slice(3);
    const date = new Date(time), now = date.getUTCHours() * 60 + date.getUTCMinutes();
    const start = minutes(filter.start), end = minutes(filter.end);
    if (!(start < end ? now >= start && now < end : now >= start || now < end)) return null;   // `end` before `start`: over midnight
  }
  const listed = list => (list || []).some(entry => { const name = entry.toLowerCase(); return site === name || site.endsWith("." + name); });
  if (listed(filter.sites)) return "the site is on the blocked list";
  const category = (filter.blocked || []).find(name => listed(filter.categories?.[name]));
  return category ? `the site is in the ${category} category` : null;
}

function proxy(conn, path, via) {
  const node = conn.node;
  const url = /^http:\/\/([^/:\s]+)(?::(\d{1,5}))?(\/\S*)?$/i.exec(path);
  if (!url) return reply(conn, 400, "This is a web proxy. Enter its address as the web proxy on your computer.");
  const site = url[1].toLowerCase().replace(/\.$/, ""), port = +(url[2] || 80), page = url[3] || "/";
  const time = deviceTime(node), reason = blockReason(node.services.filter, site, time);
  const log = node.webLog ||= [];
  log.push({time, client: conn.raddr, site, path: page, ...(reason ? {reason} : {})});
  if (log.length > LOG_LIMIT) log.shift();
  node.log("filter", `${conn.raddr} asked for ${site}${page}: ${reason ? "blocked" : "allowed"}`);
  if (reason) return reply(conn, 403, `Page blocked\n\nThe web filter does not allow ${site}: ${reason}.`);
  lookUp(node, site, address => {
    if (!address) return reply(conn, 502, `The web proxy could not find ${site}. Check the name and the proxy's DNS server.`);
    fetchPage(node, address, port, page, port === 80 ? site : `${site}:${port}`, via, PROXY_TIMEOUT,
      r => r.status ? reply(conn, r.status, r.body) : reply(conn, 502, `${site} did not answer.`));
  });
}

/** The proxy asks its own name server, without running the clock. */
function lookUp(node, name, done) {
  if (IPV4.test(name)) return done(name);
  const server = node.nameServers()[0];
  if (!server) return done(null);
  if (node.owns(server)) return done(node.services.dns ? node.dnsAnswer(name).a ?? null : null);
  udpRequest(node.net, node.name, server, 53, {q: name}, {later: r => done(r.ok ? r.payload.a ?? null : null)});
}
