// Device logins checked by a server: method lists, RADIUS (RFC 2865/2866), TACACS+ (RFC 8907), and the rule for falling back.
import test from "node:test";
import assert from "node:assert/strict";
import {applySpec, loadSpec, validateSpec, validateActions, ACTIONS} from "../src/spec.js";
import {credentialDigest, obscurePassword} from "../src/management.js";
import {describeResult} from "../src/report.js";

const KEY = "sharedkey1";
export function lab({aaa = {}, management = {}, services, link} = {}) {
  return {nodes: [
    {name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/24"}, management: {
      aaa: {newModel: true, ...aaa},
      users: {local: {secret: credentialDigest("localpass")}},
      radius: {servers: [{name: "A", address: "10.0.0.10", key: KEY}]},
      tacacs: {servers: [{name: "B", address: "10.0.0.10", key: KEY}]},
      ...management}},
    {name: "S1", kind: "switch"},
    {name: "SRV", kind: "server", ifaces: {eth0: "10.0.0.10/24"}, services: services ?? {
      radius: {clients: {"10.0.0.1": KEY}, users: {net: "serverpass", local: "other"}},
      tacacs: {clients: {"10.0.0.1": KEY}, users: {net: "serverpass", local: "other"}}}},
    {name: "PC", kind: "host", ifaces: {eth0: "10.0.0.2/24"}},
  ], links: [["R1:eth0", "S1:p1"], ["SRV:eth0", "S1:p2"], ["PC:eth0", "S1:p3"], ...(link || [])]};
}
export function network(spec) {
  const v = validateSpec(spec);
  assert.ok(v.ok, JSON.stringify(v.errors));
  const net = loadSpec(spec), frames = [];
  (net.taps ||= new Set()).add((node, port, frame) => { if (node.name === "R1" || node.name === "SRV") frames.push({node: node.name, frame}); });
  return {net, frames};
}
const login = (net, username, password, extra = {}) => ACTIONS.aaa.run(net, {do: "aaa", src: "R1", kind: "login", line: "console", username, password, ...extra});
const methods = list => ({login: {default: list}});
const serverDown = net => net.setLink("SRV:eth0", false);

test("local, none, enable and line methods", () => {
  let {net} = network(lab({aaa: methods(["local"])}));
  assert.equal(login(net, "local", "localpass").ok, true);
  assert.deepEqual([login(net, "local", "wrong").ok, login(net, "nobody", "localpass").ok], [false, false]);
  ({net} = network(lab({aaa: methods(["none"])})));
  assert.equal(login(net, "", "").ok, true);
  ({net} = network(lab({aaa: methods(["enable"]), management: {enable: {secret: credentialDigest("en")}}})));
  assert.deepEqual([login(net, "", "en").ok, login(net, "", "no").ok], [true, false]);
  ({net} = network(lab({aaa: methods(["line"]), management: {console: {password: "con"}}})));
  assert.deepEqual([login(net, "", "con").ok, login(net, "", "no").ok], [true, false]);
});

test("a method that cannot answer is passed over; the end of the list is a refusal", () => {
  let {net} = network(lab({aaa: methods(["enable", "local"])}));   // no enable password set
  assert.equal(login(net, "local", "localpass").ok, true);
  ({net} = network(lab({aaa: methods(["enable"])})));
  const r = login(net, "local", "localpass");
  assert.deepEqual([r.ok, r.reason], [false, "no method answered"]);
});

test("default lists: vty falls back to local accounts, console asks nothing, an unknown named list refuses", () => {
  const {net} = network(lab({management: {console: {authList: "MISSING"}}}));
  assert.equal(login(net, "local", "localpass").ok, false);
  const open = network(lab()).net;
  assert.equal(login(open, "", "").ok, true);
  assert.equal(login(open, "local", "localpass", {line: "vty"}).ok, true);
  assert.equal(login(open, "local", "wrong", {line: "vty"}).ok, false);
});

for (const group of ["radius", "tacacs+"]) {
  const list = methods([group, "local"]);
  test(`${group}: the server accepts and refuses, and a refusal never falls back`, () => {
    const {net} = network(lab({aaa: list}));
    assert.equal(login(net, "net", "serverpass").ok, true);
    assert.equal(login(net, "net", "wrong").ok, false);
    const r = login(net, "local", "localpass");   // the local account is right, the server's is different
    assert.deepEqual([r.ok, r.reason], [false, "refused"]);
  });

  test(`${group}: a server that does not answer lets the next method try`, () => {
    const {net} = network(lab({aaa: list}));
    serverDown(net);
    const before = net.time;
    assert.equal(login(net, "local", "localpass").ok, true);
    assert.ok(net.time - before >= 5, "it waited for the server first");
    assert.equal(login(net, "net", "serverpass").ok, false);
  });

  test(`${group}: a wrong key, an unknown client, no route or no service all count as no answer`, () => {
    const service = {clients: {"10.0.0.1": "different"}, users: {local: "other"}};
    for (const services of [{radius: service, tacacs: service}, {radius: {...service, clients: {}}, tacacs: {...service, clients: {}}}, {}]) {
      const {net} = network(lab({aaa: list, services}));
      assert.equal(login(net, "local", "localpass").ok, true, JSON.stringify(Object.keys(services)));
    }
    const away = {servers: [{name: "X", address: "172.16.0.1", key: KEY}]};
    const {net} = network(lab({aaa: list, management: {radius: away, tacacs: away}}));
    assert.equal(login(net, "local", "localpass").ok, true);
  });

  test(`${group}: a second server is asked when the first is silent, not when it refuses`, () => {
    const two = first => ({servers: [{name: "1", address: first, key: KEY}, {name: "2", address: "10.0.0.10", key: KEY}]});
    let {net} = network(lab({aaa: list, management: {radius: two("10.0.0.99"), tacacs: two("10.0.0.99")}}));
    assert.equal(login(net, "net", "serverpass").ok, true);
    const spec = lab({aaa: list, management: {radius: two("10.0.0.20"), tacacs: two("10.0.0.20")}});
    spec.nodes.push({name: "SRV2", kind: "server", ifaces: {eth0: "10.0.0.20/24"}, services: {
      radius: {clients: {"10.0.0.1": KEY}, users: {}}, tacacs: {clients: {"10.0.0.1": KEY}, users: {}}}});
    spec.links.push(["SRV2:eth0", "S1:p4"]);
    ({net} = network(spec));
    assert.equal(login(net, "net", "serverpass").ok, false);
  });
}

const payloads = frames => frames.filter(f => f.frame.type === "ipv4").map(f => f.frame.ip).filter(Boolean)
  .flatMap(ip => [ip.udp?.payload?.radius, ip.proto === "tcp" ? ip.tcp.data : null]).filter(x => typeof x === "string");

test("on the wire: RADIUS hides only the password, TACACS+ the whole body", () => {
  let {net, frames} = network(lab({aaa: methods(["radius"])}));
  assert.equal(login(net, "net", "serverpass").ok, true);
  let wire = payloads(frames).join("");
  assert.match(wire, /net/);
  assert.doesNotMatch(wire, /serverpass|sharedkey1/);
  ({net, frames} = network(lab({aaa: methods(["tacacs+"])})));
  assert.equal(login(net, "net", "serverpass").ok, true);
  wire = payloads(frames).join("");
  assert.ok(wire.length > 40);
  assert.doesNotMatch(wire, /serverpass|sharedkey1|net/);
  assert.equal(wire.charCodeAt(0), 0xc0);
  assert.ok(frames.some(f => f.frame.ip?.tcp?.dport === 49));
});

test("ports, timeout, retransmit and source interface are used", () => {
  const {net, frames} = network(lab({aaa: methods(["radius", "local"]), management: {radius: {timeout: 2, retransmit: 1, source: "eth0",
    servers: [{name: "A", address: "10.0.0.10", key: KEY, authPort: 1645}]}}}));
  const before = net.time;
  assert.equal(login(net, "local", "localpass").ok, true);
  assert.ok(Math.abs(net.time - before - 4) < 0.5, String(net.time - before));
  assert.equal(frames.filter(f => f.node === "R1" && f.frame.ip?.udp?.dport === 1645).length, 2);
});

test("exec authorization gives the level the server or account says", () => {
  const services = {radius: {clients: {"10.0.0.1": KEY}, users: {net: "serverpass"}, privilege: {net: 15}},
    tacacs: {clients: {"10.0.0.1": KEY}, users: {net: "serverpass"}, privilege: {net: 15}}};
  for (const group of ["radius", "tacacs+"]) {
    const {net} = network(lab({services, aaa: {...methods([group, "local"]), exec: {default: [group, "local"]}},
      management: {privileges: {local: 15}}}));
    assert.equal(login(net, "net", "serverpass", {line: "vty"}).level, 15, group);
    assert.equal(login(net, "net", "serverpass").level, 1, "the console is not authorized unless asked");
    serverDown(net);
    assert.equal(login(net, "local", "localpass", {line: "vty"}).level, 15, group);
  }
  const {net} = network(lab({services, aaa: {...methods(["local"]), exec: {default: ["tacacs+"]}}}));
  const r = login(net, "local", "localpass", {line: "vty"});   // the server has no such user
  assert.deepEqual([r.ok, r.reason], [false, "not authorized"]);
});

test("enable authentication by list", () => {
  const services = {radius: {clients: {"10.0.0.1": KEY}, users: {$enab15$: "ena"}},
    tacacs: {clients: {"10.0.0.1": KEY}, users: {net: "serverpass"}, privilege: {net: 15}}};
  const enable = (net, username, password) => ACTIONS.aaa.run(net, {do: "aaa", src: "R1", kind: "enable", line: "console", username, password});
  let {net} = network(lab({services, aaa: {enable: ["radius"]}}));
  assert.deepEqual([enable(net, "x", "ena").ok, enable(net, "x", "no").ok], [true, false]);
  ({net} = network(lab({services, aaa: {enable: ["tacacs+", "enable"]}, management: {enable: {secret: credentialDigest("en")}}})));
  assert.deepEqual([enable(net, "net", "serverpass").ok, enable(net, "net", "en").ok], [true, false]);
  serverDown(net);
  assert.equal(enable(net, "net", "en").ok, true);
});

test("exec accounting leaves start and stop records on the server", () => {
  for (const group of ["radius", "tacacs+"]) {
    const {net, frames} = network(lab({aaa: {...methods([group]), acct: {default: {when: "start-stop", methods: [group]}}}}));
    assert.equal(login(net, "net", "serverpass", {line: "vty"}).ok, true);
    net.settle(2);
    ACTIONS.aaa.run(net, {do: "aaa", src: "R1", kind: "stop", line: "vty", username: "net"});
    const log = net.node("SRV").accountingLog;
    assert.deepEqual(log.map(e => [e.action, e.user, e.client, e.protocol]),
      [["start", "net", "10.0.0.1", group === "radius" ? "RADIUS" : "TACACS+"], ["stop", "net", "10.0.0.1", group === "radius" ? "RADIUS" : "TACACS+"]]);
    if (group === "radius") assert.ok(frames.some(f => f.frame.ip?.udp?.dport === 1813));
  }
});

test("debug and counters record what happened without any password or key", () => {
  const {net} = network(lab({aaa: methods(["tacacs+", "local"])}));
  login(net, "net", "serverpass");
  serverDown(net);
  login(net, "local", "localpass");
  const text = net.trace.filter(e => e.event === "aaa").map(e => e.detail).join("\n");
  assert.match(text, /did not answer/);
  assert.doesNotMatch(text, /serverpass|localpass|sharedkey1/);
  const [stats] = net.node("R1").aaaStats.values();
  assert.deepEqual([stats.requests, stats.accepts, stats.timeouts], [2, 1, 1]);
});

test("remote logins over SSH and Telnet use the lists", () => {
  const {net} = network(lab({aaa: methods(["tacacs+", "local"]), management: {domainName: "lab.test", rsa: 2048, vty: {last: 4, transport: "all"}}}));
  net.node("R1").management;   // hostname R1 is not a default name
  const run = a => ACTIONS.management.run(net, {do: "management", src: "PC", dst: "10.0.0.1", ...a});
  const probe = run({protocol: "ssh", stage: "probe"});
  assert.deepEqual([probe.ok, probe.login, probe.aaa], [true, "local", true]);
  const ssh = password => run({protocol: "ssh", stage: "authenticate", username: "net", sealed: obscurePassword(password), length: password.length});
  assert.equal(ssh("serverpass").ok, true);
  assert.equal(ssh("wrong").ok, false);
  assert.equal(run({protocol: "telnet", stage: "authenticate", username: "net", password: "serverpass"}).ok, true);
  serverDown(net);
  assert.equal(run({protocol: "telnet", stage: "authenticate", username: "local", password: "localpass"}).ok, true);
});

test("bad AAA settings are refused", () => {
  for (const management of [
    {aaa: {newModel: true, login: {default: ["ldap"]}}},
    {aaa: {newModel: true, acct: {default: {when: "sometimes", methods: ["radius"]}}}},
    {radius: {servers: [{name: "A", address: "nope"}]}},
    {tacacs: {timeout: 0}},
    {privileges: {local: 16}},
  ]) assert.equal(validateSpec(lab({management})).ok, false, JSON.stringify(management));
  assert.equal(validateSpec(lab({services: {tacacs: {clients: {}}}})).ok, false);
});

test("AAA settings and the server's accounts apply to a running network, and a switch can ask too", () => {
  const first = lab({aaa: methods(["local"])});
  first.nodes[1] = {name: "S1", kind: "switch", vlans: {p1: {access: 1}, p2: {access: 1}, p3: {access: 1}}, ifaces: {vlan1: "10.0.0.3/24"}};
  const {net} = network(first);
  const srv = net.node("SRV"), r1 = net.node("R1");
  const next = structuredClone(first);
  next.nodes[0].management.aaa.login.default = ["tacacs+"];
  next.nodes[1].management = structuredClone(next.nodes[0].management);
  next.nodes[2].services.tacacs = {clients: {"10.0.0.1": KEY, "10.0.0.3": KEY}, users: {late: "latepass"}};
  const applied = applySpec(net, next);
  assert.equal(applied.ok, true, applied.reason);
  assert.equal(net.node("R1"), r1);
  assert.equal(net.node("SRV"), srv);
  assert.equal(login(net, "late", "latepass").ok, true);
  assert.equal(login(net, "late", "latepass", {src: "S1"}).ok, true);
});

test("a switch without an IP interface still signs in locally, and no server can be asked", () => {
  const spec = lab({aaa: methods(["radius", "local"])});
  spec.nodes[1].management = {aaa: {newModel: true, login: {default: ["radius", "local"]}}, users: {local: {secret: credentialDigest("localpass")}},
    radius: {servers: [{name: "A", address: "10.0.0.10", key: KEY}]}};
  const {net} = network(spec);
  const action = {do: "aaa", src: "S1", kind: "login", line: "console", username: "local", password: "localpass"};
  assert.deepEqual(validateActions([action], spec).errors, []);
  assert.equal(ACTIONS.aaa.run(net, action).ok, true);
});

test("an SSH login with a sealed password is a valid action, so it can be replayed from a saved project", () => {
  const action = {do: "management", src: "PC", dst: "10.0.0.1", protocol: "ssh", stage: "authenticate", username: "net", sealed: obscurePassword("serverpass"), length: 10};
  assert.deepEqual(validateActions([action], lab()).errors, []);
  assert.equal(validateActions([{...action, sealed: "zz"}], lab()).ok, false);
});

test("a console login and a session end read plainly in the action list", () => {
  const line = (action, result) => describeResult(action, result);
  assert.equal(line({do: "aaa", src: "R1", kind: "login"}, {ok: true}), "Console sign-in on R1: ok");
  assert.equal(line({do: "aaa", src: "R1", kind: "login", line: "console"}, {ok: false, reason: "refused"}), "Console sign-in on R1: refused");
  assert.equal(line({do: "aaa", src: "R1", kind: "enable"}, {ok: true}), "Enable password check on R1: ok");
  assert.equal(line({do: "aaa", src: "R1", kind: "stop", line: "vty"}, {ok: true}), "Session end reported by R1: ok");
});
