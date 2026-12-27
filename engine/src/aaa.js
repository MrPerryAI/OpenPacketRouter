// Authentication, exec authorization and accounting for device logins. A method list is tried in order, and the next method is used only
// when one cannot answer: no server replies, or there is nothing to check against. A refusal is final.
import {sourceFor} from "./addr.js";
import {nonce} from "./wireless-crypto.js";
import {accountingRequest, accountingResult, radiusAdmin, radiusRequest, radiusResult, RADIUS_PORT, RADIUS_ACCT_PORT} from "./radius.js";
import {tacacsAccount, tacacsAuthorize, tacacsLogin} from "./tacacs.js";
import {loginMethods} from "./aaa-config.js";
import {credentialDigest, matchesCredential} from "./management.js";

const debug = (node, text) => node.log("aaa", text);

/** The servers of one type with the global settings filled in, and the address requests leave from. */
export function serversOf(node, type) {
  const settings = node.management?.[type === "radius" ? "radius" : "tacacs"] || {};
  return (settings.servers || []).filter(s => s.address).map(s => ({
    name: s.name, address: s.address, key: s.key ?? settings.key,
    timeout: s.timeout ?? settings.timeout ?? 5,
    ...(type === "radius" ? {authPort: s.authPort ?? RADIUS_PORT, acctPort: s.acctPort ?? RADIUS_ACCT_PORT, retransmit: s.retransmit ?? settings.retransmit ?? 3}
      : {port: s.port ?? 49}),
    source: settings.source,
  }));
}
export function sourceAddress(node, server) {
  const route = node.route?.(server.address);   // a switch without an IP interface can reach no server
  if (!route) return null;
  return (server.source ? node.ifaces[server.source]?.ip : sourceFor(node.ifaces[route.iface], route.nextHop)) ?? null;
}
function statsOf(node, type, server) {
  const port = type === "radius" ? server.authPort : server.port;
  const id = `${type} ${server.address}:${port}`, all = node.aaaStats ||= new Map();
  if (!all.has(id)) all.set(id, {type, name: server.name, address: server.address, port, requests: 0, timeouts: 0, responses: 0, accepts: 0, rejects: 0, state: "up"});
  return all.get(id);
}

/** Send one UDP request up to 1 + retransmit times; `done(payload)` for the first reply `accept` takes, `done(undefined)` when none comes. */
export function radiusExchange(node, server, port, src, build, accept, done) {
  let sport = node.radiusPort ?? 49152;
  for (let n = 0; n < 16384; n++) {
    sport = sport === 65535 ? 49152 : sport + 1;
    if (!node.udpHandlers.has(sport) && !node.sockets.has(sport) && !node.udpService(sport)) break;
  }
  node.radiusPort = sport;
  const wire = build(sport & 255);
  let tries = 0, over = false;
  const finish = value => {
    if (over) return;
    over = true;
    node.udpHandlers.delete(sport);
    done(value, wire);
  };
  node.udpHandlers.set(sport, (payload, ip) => {
    if (ip.src !== server.address || ip.udp.sport !== port) return;
    if (accept(payload?.radius, wire)) finish(payload.radius);
  });
  const send = () => {
    if (over) return;
    if (tries++ > server.retransmit) return finish(undefined);
    node.sendIp({src, dst: server.address, ttl: 64, proto: "udp", udp: {sport, dport: port, size: wire.length, payload: {radius: wire}}});
    node.net._after(server.timeout, send, true);
  };
  send();
}

/** Ask one server to check a password: done({status: "pass" | "fail" | "error", privilege}) or done(undefined) when it does not answer. */
function askServer(node, type, server, request, done) {
  const src = sourceAddress(node, server);
  if (!src || !server.key) return done(undefined);
  if (type === "tacacs+") return tacacsLogin(node, {...server, source: src}, request, done);
  const authenticator = nonce(16);
  radiusExchange(node, server, server.authPort, src, id => radiusRequest({
    username: request.enable ? "$enab15$" : request.username, password: request.password, id, nasAddress: src, secret: server.key, authenticator, portType: request.line === "vty" ? 5 : 0,
  }), (wire, sent) => radiusResult(wire, sent.charCodeAt(1), authenticator, server.key) !== null,
  wire => done(wire && {status: wire.charCodeAt(0) === 2 ? "pass" : "fail", privilege: radiusAdmin(wire) ? 15 : undefined}));
}

/** Try each server of a group until one answers. The counters are of password checks (`count`); authorization and accounting only move the state. */
export function askGroup(node, type, request, ask, done, count = false) {
  const servers = serversOf(node, type).filter(s => !request.only || s.name === request.only);
  const next = i => {
    const server = servers[i];
    if (!server) return done(undefined);
    const stats = statsOf(node, type, server);
    const tally = key => { if (count) stats[key]++; };
    tally("requests");
    ask(node, type, server, request, result => {
      if (!result || result.status === "error") {
        tally("timeouts");
        stats.state = "not answering";
        debug(node, `${type} server ${server.address} did not answer`);
        return next(i + 1);
      }
      tally("responses");
      stats.state = "up";
      if (result.status !== "challenge") tally(result.status === "pass" ? "accepts" : "rejects");
      done(result);
    });
  };
  next(0);
}

const METHODS = {
  none: () => ({status: "pass"}),
  enable: (node, m, {password}) => m.enable ? check(m.enable, password) : undefined,
  line: (node, m, {password, line}) => m[line]?.password ? check({password: m[line].password}, password) : undefined,
  local: (node, m, {username, password}) => !Object.keys(m.users || {}).length ? undefined
    : check(Object.hasOwn(m.users, username) ? m.users[username] : null, password),
};
const check = (credential, password) => ({status: matchesCredential(credential, credentialDigest(password), password) ? "pass" : "fail"});

/** Walk a method list: done({ok, method, privilege}) or done({ok: false, reason}). */
function walk(node, list, request, done) {
  const next = i => {
    const method = list[i];
    if (!method) { debug(node, "no method in the list could answer: refused"); return done({ok: false, reason: "no method answered"}); }
    debug(node, `trying method ${method}`);
    const answer = result => {
      if (!result) { debug(node, `method ${method} could not answer, trying the next`); return next(i + 1); }
      debug(node, `method ${method} ${result.status === "pass" ? "accepted" : "refused"} the request`);
      done(result.status === "pass" ? {ok: true, method, privilege: result.privilege} : {ok: false, reason: "refused"});
    };
    if (method === "radius" || method === "tacacs+") return askGroup(node, method, request, askServer, answer, true);
    answer(METHODS[method](node, node.management, request));
  };
  next(0);
}

/** `aaa authorization exec`: what privilege level the session starts with. */
function authorize(node, request, authentication, done) {
  const m = node.management, list = m.aaa.exec?.[m[request.line]?.execList ?? "default"];
  const level = privilege => done({ok: true, level: privilege === 15 ? 15 : 1});
  const refused = () => done({ok: false, reason: "not authorized"});
  if (m[request.line]?.execList && !list) return refused();
  if (!list || (request.line === "console" && !m.aaa.console)) return level(1);
  const next = i => {
    const method = list[i];
    if (!method) return refused();
    if (method === "none" || method === "if-authenticated") return level(1);
    if (method === "local") return Object.hasOwn(m.users || {}, request.username) ? level(m.privileges?.[request.username]) : refused();
    const answer = result => !result ? next(i + 1) : result.status === "pass" ? level(result.privilege) : refused();
    // A RADIUS server says the level in the reply that accepted the password, so that one reply serves for both.
    if (method === "radius" && authentication.method === "radius") return level(authentication.privilege);
    askGroup(node, method, request, method === "radius" ? askServer
      : (n, type, server, req, got) => { const src = sourceAddress(n, server); return src && server.key ? tacacsAuthorize(n, {...server, source: src}, req, got) : got(undefined); }, answer);
  };
  next(0);
}

/** `aaa accounting exec`: tell the first server that answers that a session started or stopped. */
export function account(node, {username = "", status}, done = () => {}) {
  const rule = node.management?.aaa?.acct?.default;
  if (!rule || (rule.when === "stop-only" && status === "start")) return done();
  const session = String(node.aaaSession = (node.aaaSession || 0) + 1);
  const send = (n, type, server, request, got) => {
    const src = sourceAddress(n, server);
    if (!src || !server.key) return got(undefined);
    if (type === "tacacs+") return tacacsAccount(n, {...server, source: src}, request, got);
    radiusExchange(n, server, server.acctPort, src, id => accountingRequest({...request, id, nasAddress: src, secret: server.key}),
      (wire, sent) => accountingResult(wire, sent, server.key), wire => got(wire && {status: "pass"}));
  };
  const next = i => rule.methods[i] ? askGroup(node, rule.methods[i], {username, status, session}, send, result => result ? done() : next(i + 1)) : done();
  next(0);
}

/** A login (with exec authorization and the accounting start) or, with kind "enable", the privileged-mode password. */
export function authenticate(node, {kind = "login", line = "console", username = "", password = ""}, done) {
  const m = node.management;
  if (kind === "enable") return walk(node, m?.aaa?.enable || [], {username, password, line, enable: true},
    r => done(r.ok ? {ok: true, level: 15} : {ok: false, reason: r.reason}));
  const request = {username, password, line};
  debug(node, `login on ${line}${username ? ` for ${username}` : ""}`);
  walk(node, loginMethods(m, line) || [], request, result => {
    if (!result.ok) return done({ok: false, reason: result.reason});
    authorize(node, request, result, permission => {
      if (!permission.ok) { debug(node, "exec authorization refused"); return done(permission); }
      account(node, {username, status: "start"});
      done({ok: true, level: permission.level, username});
    });
  });
}
