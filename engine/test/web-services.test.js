// The load balancer and the web filter (webservices.js): two real TCP connections, health checks, sticky clients, the block page,
// the request log, hours of the day, and edits to a running network.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {Network} from "../src/network.js";
import {tcpRequest, tcpAction} from "../src/tcp.js";
import {applySpec} from "../src/live.js";
import {validateSpec} from "../src/spec.js";

const PC = "10.0.0.1", FRONT = "10.0.0.2", BLUE = "10.0.0.3", GREEN = "10.0.0.4", PROXY = "10.0.0.5", PC2 = "10.0.0.6";
const web = text => ({tcp: {80: "http"}, http: {"/": text, "/info": text + " info"}});
function spec({balancer = {pool: [BLUE, GREEN]}, filter, pc = {}, blue = {}} = {}) {
  const node = (name, ip, services, extra) => ({name, kind: name.startsWith("PC") ? "host" : "server", ifaces: {eth0: ip + "/24"}, services, ...extra});
  return {nodes: [
    node("PC", PC, pc, {nameServer: FRONT}),
    node("FRONT", FRONT, {dns: {"shop.example.com": FRONT, "play.example.com": FRONT, "www.play.example.com": FRONT, "news.example.com": FRONT}, ...(balancer ? {balancer} : web("front"))}),
    node("BLUE", BLUE, {...web("Blue"), ...blue}),
    node("GREEN", GREEN, web("Green")),
    node("PROXY", PROXY, filter ? {filter} : {}, {nameServer: FRONT}),
    node("PC2", PC2, {}),
    {name: "S", kind: "switch"}],
    links: ["PC", "FRONT", "BLUE", "GREEN", "PROXY", "PC2"].map((n, i) => [n + ":eth0", "S:p" + i])};
}
const start = options => { const net = Network.fromSpec(spec(options)); net.run(2); return net; };
const get = (net, path = "/", from = "PC", host = "shop.example.com") => tcpRequest(net, from, FRONT, 80, {http: path, host, body: true});
const bodies = (net, n, from) => Array.from({length: n}, () => get(net, "/", from).body);
const wait = (net, seconds) => net.run(net.time + seconds);
const state = net => net.node("FRONT").balancer.members().map(m => [m.address, m.healthy, m.total]);
/** Every SYN that starts a connection, as [from, to, port]. */
function connections(net) {
  const seen = [];
  net.taps = new Set([(node, ifname, f) => { if (f.type === "ipv4" && f.ip.proto === "tcp" && f.ip.tcp.flags === "S" && node.kind !== "switch") seen.push([node.name, f.ip.dst, f.ip.tcp.dport]); }]);
  return seen;
}

test("the balancer takes turns, with one TCP connection to the client and another to the server", () => {
  const net = start(), seen = connections(net);
  assert.deepEqual(bodies(net, 4), ["Blue", "Green", "Blue", "Green"]);
  assert.equal(get(net, "/info").body, "Blue info", "the path goes through");
  assert.deepEqual(seen.filter(c => c[0] === "PC")[0], ["PC", FRONT, 80]);
  assert.ok(seen.some(c => c[0] === "FRONT" && c[1] === BLUE && c[2] === 80), "a second connection from the balancer");
  assert.deepEqual(state(net), [[BLUE, true, 3], [GREEN, true, 2]]);
});

test("health checks take a dead server out without any client, and bring it back", () => {
  const net = start();
  assert.deepEqual(state(net).map(m => m[1]), [true, true]);
  net.setLink("BLUE:eth0", false);
  wait(net, 8);
  assert.deepEqual(state(net).map(m => m[1]), [false, true]);
  assert.deepEqual(bodies(net, 3), ["Green", "Green", "Green"]);
  net.setLink("BLUE:eth0", true);
  wait(net, 8);
  assert.deepEqual(state(net).map(m => m[1]), [true, true]);
  assert.deepEqual(bodies(net, 2).sort(), ["Blue", "Green"]);
});

test("a request made before the next check moves on to a server that answers", () => {
  const net = start();
  net.setLink("BLUE:eth0", false);
  assert.equal(get(net).body, "Green");
  assert.equal(state(net)[0][1], false);
});

test("a server that stops its web service, or whose firewall blocks the balancer, is down; with none left the answer is 503", () => {
  const net = start({blue: {hostFirewall: {enabled: true, rules: [{action: "block", protocol: "tcp", port: 80, remote: FRONT}]}}});
  wait(net, 8);
  assert.deepEqual(state(net).map(m => m[1]), [false, true]);
  net.node("GREEN").services.tcp = {};
  wait(net, 8);
  const r = get(net);
  assert.equal(r.status, 503);
  assert.match(r.body, /No web server is available/);
});

test("the balancer's own firewall still lets the servers' answers back in", () => {
  const s = spec();
  s.nodes[1].services.hostFirewall = {enabled: true, incoming: "block", rules: [{action: "allow", protocol: "tcp", port: 80}]};
  const net = Network.fromSpec(s); net.run(2);
  assert.deepEqual(bodies(net, 2), ["Blue", "Green"]);
});

test("sticky clients stay on their server, and move only while it is down", () => {
  const net = start({balancer: {pool: [BLUE, GREEN], sticky: true}});
  assert.deepEqual(bodies(net, 3), ["Blue", "Blue", "Blue"]);
  assert.deepEqual(bodies(net, 2, "PC2"), ["Green", "Green"]);
  net.setLink("BLUE:eth0", false); wait(net, 8);
  assert.equal(get(net).body, "Green");
});

test("least connections sends a new client to the server with the fewest requests in progress", () => {
  for (const method of ["round", "least"]) {
    const s = spec({balancer: {pool: [BLUE, GREEN], method}});
    s.links[2] = ["BLUE:eth0", "S:p2", 300];   // a slow server: its request stays in progress
    const net = Network.fromSpec(s); net.run(6);
    const answers = [];
    const ask = () => tcpRequest(net, "PC", FRONT, 80, {http: "/", body: true, later: r => answers.push(r.body)});
    ask(); wait(net, 0.1);   // to Blue, still waiting for it
    ask(); wait(net, 0.1);   // to Green, done
    ask(); wait(net, 4);
    assert.deepEqual(answers.sort(), method === "least" ? ["Blue", "Green", "Green"] : ["Blue", "Blue", "Green"], method);
  }
});

test("the pool, method and sticky setting can change while it runs, and the result is that of a freshly started network", () => {
  const net = start();
  bodies(net, 3);
  for (const balancer of [{pool: [GREEN]}, {pool: [GREEN, BLUE], sticky: true}, {pool: [BLUE, GREEN]}, null, {pool: [BLUE, GREEN], method: "least"}]) {
    const next = spec({balancer});
    applySpec(net, next);
    const fresh = Network.fromSpec(next); fresh.run(2);
    wait(net, 6);
    const got = bodies(net, 4).sort(), want = bodies(fresh, 4).sort();
    assert.deepEqual(got, want, JSON.stringify(balancer));
  }
});

const filtered = filter => ({filter, balancer: null, pc: {webProxy: PROXY}});
const browse = (net, host) => tcpAction(net, {do: "tcp", src: "PC", dst: host, port: 80, http: "/", body: true});

test("the web filter refuses a listed site with a page that says why, and logs who asked for what", () => {
  const net = start(filtered({sites: ["play.example.com"], categories: {news: ["news.example.com"]}, blocked: ["news"]}));
  const seen = connections(net);
  assert.equal(browse(net, "shop.example.com").body, "front");
  assert.deepEqual(seen.map(c => c.join(" ")), [`PC ${PROXY} 8080`, `PROXY ${FRONT} 80`], "the PC talks to the proxy, the proxy to the site");
  const refused = browse(net, "play.example.com");
  assert.equal(refused.status, 403);
  assert.equal(refused.body, "Page blocked\n\nThe web filter does not allow play.example.com: the site is on the blocked list.");
  assert.equal(browse(net, "www.play.example.com").status, 403, "names under a listed site");
  assert.match(browse(net, "news.example.com").body, /in the news category/);
  assert.deepEqual(net.node("PROXY").webLog.map(e => [e.client, e.site, !!e.reason]),
    [[PC, "shop.example.com", false], [PC, "play.example.com", true], [PC, "www.play.example.com", true], [PC, "news.example.com", true]]);
});

test("the proxy looks names up itself, so a PC with a proxy needs no DNS server", () => {
  const s = spec(filtered({}));
  delete s.nodes[0].nameServer;
  const net = Network.fromSpec(s); net.run(2);
  assert.equal(browse(net, "shop.example.com").body, "front");
  const missing = browse(net, "nowhere.example.com");
  assert.equal(missing.status, 502);
  assert.match(missing.body, /could not find nowhere\.example\.com/);
});

test("blocking hours follow the filter server's clock, also over midnight", () => {
  for (const [clock, blocked] of [["07:59:00", false], ["08:00:00", true], ["14:59:00", true], ["15:00:00", false]]) {
    const s = spec(filtered({sites: ["play.example.com"], start: "08:00", end: "15:00"}));
    s.nodes[4].management = {clock: `2026-12-22T${clock}Z`};
    const net = Network.fromSpec(s);
    assert.equal(browse(net, "play.example.com").status, blocked ? 403 : 200, clock);
  }
  const s = spec(filtered({sites: ["play.example.com"], start: "22:00", end: "06:30"}));
  const net = Network.fromSpec(s);   // the clock starts at midnight
  assert.equal(browse(net, "play.example.com").status, 403);
  const next = structuredClone(s);
  next.nodes[4].management = {clock: "2026-12-22T12:00:00Z"};
  applySpec(net, next);
  assert.equal(browse(net, "play.example.com").status, 200, "setting the clock on a running server");
});

test("filter and proxy settings change on a running network and keep the log", () => {
  const net = start(filtered({sites: ["play.example.com"]}));
  assert.equal(browse(net, "play.example.com").status, 403);
  applySpec(net, spec(filtered({})));
  assert.equal(browse(net, "play.example.com").status, 200);
  assert.equal(net.node("PROXY").webLog.length, 2);
  applySpec(net, spec({...filtered({}), pc: {}}));
  browse(net, "shop.example.com");
  assert.equal(net.node("PROXY").webLog.length, 2, "without the proxy setting the PC goes direct");
  applySpec(net, spec({balancer: null, pc: {webProxy: PROXY}}));
  assert.equal(browse(net, "shop.example.com").error, "refused", "no filter service any more");
});

test("two balancers that point at each other give up instead of going round", () => {
  const s = spec({balancer: {pool: [BLUE]}});
  s.nodes[2].services = {balancer: {pool: [FRONT]}};
  const net = Network.fromSpec(s); net.run(20);
  assert.equal(get(net).status, 503);
});

test("balancer and filter work through NAT and a router access list", () => {
  const lab = JSON.parse(readFileSync(new URL("../../validate/nat/nat-lab.json", import.meta.url)));
  const node = name => lab.nodes.find(d => d.name === name);
  node("B").services = {webProxy: "10.1.0.10", hostFirewall: {enabled: true, incoming: "block"}};
  node("A").services = {filter: {sites: ["play.example.org"]}, dns: {"shop.example.org": "10.1.0.20", "play.example.org": "10.1.0.20"}};
  node("A").nameServer = "10.1.0.10";
  node("W").services = {balancer: {pool: ["203.0.113.50"]}};
  node("S").services = {tcp: {80: "http"}, http: {"/": "Across NAT"}, hostFirewall: {enabled: true, incoming: "block", rules: [{action: "allow", protocol: "tcp", port: 80}]}};
  node("R").acl = {lists: {WEB: [{action: "permit", proto: "tcp", dport: 80}]}, bind: {eth0: {in: "WEB"}}};
  const live = Network.fromSpec(structuredClone(lab));
  const ask = (net, host) => tcpRequest(net, "B", "10.1.0.20", 80, {host, http: "/", body: true});
  for (const allowed of [true, false, true]) {
    node("R").acl.lists.WEB[0].action = allowed ? "permit" : "deny";
    const saved = JSON.parse(JSON.stringify(lab));
    assert.deepEqual(validateSpec(saved).errors, []);
    applySpec(live, saved);
    for (const net of [live, Network.fromSpec(saved)]) {
      net.run(net.time + 6);
      assert.equal(ask(net, "play.example.org").status, 403);
      const r = ask(net, "shop.example.org");
      assert.equal(r.status, allowed ? 200 : 503);
      if (allowed) assert.equal(r.body, "Across NAT");
    }
  }
});

test("wrong settings are refused with a plain reason at the setting", () => {
  const problem = (kind, key, value) => {
    const r = validateSpec({version: 1, nodes: [{kind, name: "S", ifaces: {eth0: "10.0.0.1/24"}, services: {[key]: value}}], links: []});
    assert.ok(r.errors.every(e => e.path.endsWith("services." + key)), JSON.stringify(r.errors));
    return r.errors.map(e => e.message).join("\n");
  };
  assert.match(problem("server", "balancer", {pool: []}), /at least one IPv4 address/);
  assert.match(problem("server", "balancer", {pool: ["10.0.0.1"]}), /own address/);
  assert.match(problem("server", "balancer", {pool: ["10.0.0.3", "10.0.0.3"]}), /twice/);
  assert.match(problem("server", "balancer", {pool: ["10.0.0.3"], method: "random"}), /round or least/);
  assert.match(problem("host", "balancer", {pool: ["10.0.0.3"]}), /only a server/);
  assert.match(problem("server", "filter", {blocked: ["games"]}), /categories that exist/);
  assert.match(problem("server", "filter", {sites: ["http://example.com/"]}), /site names/);
  assert.match(problem("server", "filter", {start: "8", end: "15:00"}), /times like 08:00/);
  assert.match(problem("server", "filter", {categories: {games: "x"}}), /list of site names/);
  assert.match(problem("server", "filter", "on"), /web filter may have/);
  assert.match(problem("host", "webProxy", "proxy.example.com"), /IPv4 address/);
});

test("a key the simulator has never read, such as https, still opens", () => {
  assert.equal(validateSpec({version: 1, nodes: [{kind: "server", name: "S", ifaces: {eth0: "10.0.0.1/24"}, services: {https: true}}], links: []}).ok, true);
});

test("a web server that answers with an error is up, and only one that does not answer is down", () => {
  const net = start({blue: {http: {"/other": "x"}}});
  wait(net, 6);
  const [blue] = net.node("FRONT").balancer.members();
  assert.equal(blue.healthy, true);
  assert.equal(blue.seen, "answered 404");
  assert.equal(get(net).status, 404, "its answer goes to the client");
  const off = start({blue: {tcp: {}}});
  wait(off, 6);
  const [gone, green] = off.node("FRONT").balancer.members();
  assert.deepEqual([gone.healthy, gone.seen, green.seen], [false, "refused the connection", "answered 200"]);
});

test("a project cannot give a balancer or filter a port that the server already uses", () => {
  const problems = change => { const s = spec({filter: {}}); change(s.nodes); return JSON.stringify(validateSpec(s).errors || []); };
  assert.match(problems(nodes => { nodes[1].services.tcp = {80: "http"}; }), /port 80 /);
  assert.match(problems(nodes => { nodes[4].services.tcp = {8080: "echo"}; }), /port 8080 /);
});
