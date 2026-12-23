// Internet connections: modems, the provider cloud, PPPoE, PPP on serial lines and the speed test.
import test from "node:test";
import assert from "node:assert/strict";
import {loadSpec, validateSpec, ACTIONS} from "../src/spec.js";
import {speedTest} from "../src/speedtest.js";
import {modemStatus} from "../src/wan.js";
import {adslDown} from "../src/wan-line.js";
import {encodeFrame, wireLength} from "../src/pcap.js";
import {lossModel} from "../src/link.js";
import {applySpec} from "../src/live.js";
import {pinMacs} from "../src/pinmacs.js";

const site = ({modem = "DSL-MODEM", plug = "Phone1", length, settings, password = "secret", cable, auth = "chap"} = {}) => ({version: 1, nodes: [
  {name: "HOME", kind: "router", model: "R2", ifaces: {Dialer1: "negotiated"}, pppoeClient: {"GigabitEthernet0/1": 1},
    dialers: {Dialer1: {pool: 1, ppp: true, ...(auth === "chap" ? {chap: {hostname: "home", password}} : {pap: {username: "home", password}})}}, routes: [["0.0.0.0/0", "Dialer1"]]},
  {name: "M", kind: "modem", model: modem, ...(settings ? {modem: settings} : {})},
  {name: "ISP", kind: "cloud", model: "ISP"},
  {name: "ISPR", kind: "router", model: "R2", ifaces: {}, pppoeServer: {"GigabitEthernet0/0": {address: "203.0.113.1", pool: ["203.0.113.10", "203.0.113.11"], auth, users: {home: "secret"}}}}],
  links: [["HOME:GigabitEthernet0/1", "M:Ethernet0"], ["M:Line0", `ISP:${plug}`, 1, {...(length ? {length} : {}), ...(cable ? {cable} : {})}], ["ISP:Uplink1", "ISPR:GigabitEthernet0/0"]]});
const up = spec => { assert.deepEqual(validateSpec(spec).errors, []); const net = loadSpec(spec); net.run(3); return net; };
const session = net => net.node("HOME").pppoe.describe()[0];
const ping = (net, size) => ACTIONS.ping.run(net, {do: "ping", src: "HOME", dst: "203.0.113.1", size, df: true});

test("each modem reaches the provider and PPPoE comes up with CHAP and PAP", () => {
  for (const [modem, plug] of [["DSL-MODEM", "Phone1"], ["CABLE-MODEM", "Coax1"], ["ONT", "Fiber1"], ["CELL-MODEM", "Cellular1"]]) for (const auth of ["chap", "pap"]) {
    const net = up(site({modem, plug, auth}));
    assert.equal(session(net).state, "up", `${modem} ${auth}`);
    assert.equal(session(net).address, "203.0.113.10");
    assert.equal(modemStatus(net, "M").line, "on");
  }
});

test("a wrong password, a wrong plug and a telephone with no filter keep the session down", () => {
  assert.match(session(up(site({password: "guess"}))).reason, /refused/);
  assert.match(validateSpec(site({plug: "Coax1"})).errors[0].message, /RJ-11.*F connector.*different connectors/);
  const phone = up(site({settings: {telephone: true}}));
  assert.equal(session(phone).state === "up", false);
  assert.equal(modemStatus(phone, "M").line, "blinking");
  assert.equal(session(up(site({settings: {telephone: true, filter: true}}))).state, "up");
});

test("the 1492-byte MTU of PPPoE", () => {
  const net = up(site());
  assert.equal(ping(net, 1464).ok, true);
  assert.equal(ping(net, 1465).ok, false);
});

test("DSL slows with the length of the line, and the speed test measures it", () => {
  assert.ok(adslDown(2000) > adslDown(4000) && adslDown(4000) > adslDown(5000));
  const down = length => speedTest(up(site({length})), "HOME", "203.0.113.1").down.mbps;
  assert.ok(down(2000) > down(5000) * 3);
});

test("PPPoE frames are the size the capture file writes", () => {
  const net = loadSpec(site()), seen = [];
  net.taps.add((node, ifname, f) => { if (f.type === "pppoed" || f.type === "pppoes") seen.push(f); });
  net.run(3);
  assert.ok(seen.length >= 10);
  for (const f of seen) assert.equal(encodeFrame(f).length, wireLength(f));
});

// The router's own method: each end has a `username` account named after the other's hostname (management.users).
const line = (a, b) => ({version: 1, nodes: [["A", "10.0.0.1/30", a], ["B", "10.0.0.2/30", b]].map(([name, cidr, x]) => ({name, kind: "router", model: "R2",
  ifaces: {"Serial0/1/0": cidr}, encapsulation: {"Serial0/1/0": "ppp"}, ...(name === "A" ? {clockRate: {"Serial0/1/0": 64000}} : {}),
  ...(x.ppp ? {ppp: {"Serial0/1/0": x.ppp}} : {}), ...(x.users ? {management: {users: Object.fromEntries(Object.entries(x.users).map(([u, password]) => [u, {password}]))}} : {})})),
  links: [["A:Serial0/1/0", "B:Serial0/1/0", 1, {cable: "serial", dce: "A:Serial0/1/0"}]]});
const status = spec => { assert.deepEqual(validateSpec(spec).errors, []); return loadSpec(spec).linkStatus()[0]; };

test("PPP CHAP and PAP on a serial line use the username accounts", () => {
  const chap = {authentication: "chap"};
  assert.equal(status(line({users: {B: "pw"}, ppp: chap}, {users: {A: "pw"}, ppp: chap})).up, true);
  assert.equal(status(line({users: {B: "pw"}, ppp: chap}, {users: {A: "pw"}})).up, true, "one end asking is enough");
  assert.match(status(line({users: {B: "pw"}, ppp: chap}, {users: {A: "other"}, ppp: chap})).reason, /CHAP/);
  assert.match(status(line({users: {B: "pw"}, ppp: chap}, {})).reason, /no password/);
  assert.match(status(line({ppp: chap}, {users: {A: "pw"}})).reason, /username B/);
  assert.equal(status(line({users: {HQ: "pw"}, ppp: chap}, {ppp: {chap: {hostname: "HQ", password: "pw"}}})).up, true, "ppp chap hostname and password");
  assert.match(status(line({users: {B: "pw"}, ppp: chap}, {users: {A: "other"}, ppp: {chap: {password: "pw"}}})).reason, /CHAP/, "a username entry is used before ppp chap password");
  const pap = {authentication: "pap"}, sends = {pap: {username: "branch", password: "pw"}};
  assert.equal(status(line({users: {branch: "pw"}, ppp: pap}, {ppp: sends})).up, true);
  assert.match(status(line({users: {branch: "other"}, ppp: pap}, {ppp: sends})).reason, /PAP/);
  assert.match(status(line({users: {branch: "pw"}, ppp: pap}, {})).reason, /PAP/);
});

test("shutdown on a dialer ends the session at both ends, and no shutdown dials again", () => {
  const net = up(site()), sent = [];
  net.taps.add((node, ifname, f) => { if (node.name === "HOME" && (f.type === "pppoed" || f.ppp)) sent.push(f.pppoe.code ?? `${f.ppp.protocol} ${f.ppp.code}`); });
  const shut = {...site(), nodes: site().nodes.map(n => n.name === "HOME" ? {...n, shutdown: ["Dialer1"]} : n)};
  assert.notEqual(applySpec(net, shut).ok, false);
  net.run(5);
  assert.equal(session(net).state, "down");
  assert.match(session(net).reason, /shut down/);
  assert.equal(net.node("HOME").ifaces.Dialer1.ip, undefined);
  assert.equal(net.node("ISPR").pppoe.describe().length, 0);
  assert.deepEqual(sent.filter(x => x === "lcp Terminate-Request" || x === "PADT"), ["lcp Terminate-Request", "PADT"]);
  applySpec(net, site());
  net.run(net.time + 5);
  assert.equal(session(net).state, "up");
});

test("a dialer saved shut dials when it is turned on", () => {
  const shut = {...site(), nodes: site().nodes.map(n => n.name === "HOME" ? {...n, shutdown: ["Dialer1"]} : n)};
  const net = up(shut);
  assert.equal(session(net).state, "down");
  assert.match(session(net).reason, /shut down/);
  applySpec(net, site());
  net.run(net.time + 5);
  assert.equal(session(net).state, "up");
});

test("the provider can route a caller's LAN at the address it gave the caller", () => {
  const spec = site(), isp = spec.nodes.find(n => n.name === "ISPR");
  isp.routes = [["192.168.1.0/24", "203.0.113.10"]];
  const net = up(spec);
  const route = net.node("ISPR").routingTable().find(r => r.cidr === "192.168.1.0/24");
  assert.equal(route?.via, "203.0.113.10");
});

test("a client whose standard the access point does not speak is told so, not that it is out of range", () => {
  const net = loadSpec({version: 1, nodes: [{name: "AP", kind: "host", model: "AP", pos: [0, 0], wlan: {ssid: "F", channel: 1, security: "open", standard: "802.11b"}},
    {name: "LT", kind: "host", model: "WLAPTOP", pos: [10, 0], wifi: {ssid: "F", standard: "802.11a"}}], links: []});
  net.run(10);
  assert.equal(net.wireless.stations()[0].state, "no common standard");
});

// Keepalives (LCP echo): every 10 s, and the link is given up after 5 echoes with no answer (IOS `keepalive`; pppd lcp-echo-failure).
test("a PPPoE session whose line fails beyond the modem goes down after 5 unanswered echoes, and comes back", () => {
  const net = up(site()), asked = {HOME: 0, ISPR: 0};
  net.run(34);
  assert.equal(session(net).state, "up", "answered echoes keep it up");
  net.taps.add((node, ifname, f) => { if (f.ppp?.code === "Echo-Request" && node.name in asked) asked[node.name]++; });
  net.setLink("M:Line0", false);
  net.run(34 + 45);
  assert.equal(session(net).state, "up", "the router's own cable is fine, so only the echoes can tell");
  net.run(34 + 65);
  assert.notEqual(session(net).state, "up");
  assert.equal(net.node("HOME").ifaces.Dialer1.ip, undefined);
  assert.equal(net.node("ISPR").pppoe.describe().length, 0, "the provider drops its side and frees the address");
  assert.deepEqual(asked, {HOME: 5, ISPR: 5});
  net.setLink("M:Line0", true);
  net.run(34 + 90);
  assert.equal(session(net).state, "up");
  assert.equal(ping(net, 100).ok, true);
});

test("PPP on a serial line: line protocol goes down when nothing comes back, and up again when it does", () => {
  const net = loadSpec({version: 1, nodes: [
    {name: "A", kind: "router", model: "R2", ifaces: {"Serial0/1/0": "10.0.0.1/30"}, clockRate: {"Serial0/1/0": 64000}, encapsulation: {"Serial0/1/0": "ppp"}},
    {name: "B", kind: "router", model: "R2", ifaces: {"Serial0/1/0": "10.0.0.2/30"}, encapsulation: {"Serial0/1/0": "ppp"}}],
    links: [["A:Serial0/1/0", "B:Serial0/1/0", 1, {cable: "serial", dce: "A:Serial0/1/0"}]]});
  const port = name => net.node(name).ifaces["Serial0/1/0"], state = () => ["A", "B"].map(n => net.node(n).linkUp(port(n)));
  net.run(35);
  assert.deepEqual(state(), [true, true]);
  const line = port("A").shaper;
  port("A").shaper = null;
  lossModel(net, "A:Serial0/1/0", {toBad: 0, toGood: 0, inBad: 0, inGood: 1});   // one direction lost: neither end hears an answer
  net.run(35 + 45);
  assert.deepEqual(state(), [true, true]);
  net.run(35 + 65);
  assert.deepEqual(state(), [false, false]);
  assert.equal(net.linkStatus()[0].up, false);
  assert.match(net.linkStatus()[0].reason, /keepalive/);
  assert.equal(net.node("A").routingTable().some(r => r.cidr === "10.0.0.0/30"), false);
  port("A").shaper = line;
  net.run(35 + 80);
  assert.deepEqual(state(), [true, true]);
  assert.equal(net.linkStatus()[0].reason, null);
});

test("modems and the provider keep their MAC addresses in the project; a dialer and a session have none", () => {
  const kept = pinMacs(site());
  assert.deepEqual(validateSpec(kept).warnings, []);
  assert.ok(kept.nodes.find(n => n.name === "M").macs && kept.nodes.find(n => n.name === "ISP").macs);
  assert.equal(pinMacs(kept), kept, "opening it again changes nothing");
  const net = up(kept);
  assert.equal(net.node("HOME").ifaces.Dialer1.mac, null);
  assert.equal(net.node("ISPR").ifaces["Virtual-Access1"].mac, null);
});
