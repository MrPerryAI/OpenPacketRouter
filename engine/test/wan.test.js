// Internet connections: modems, the provider cloud, PPPoE, PPP on serial lines and the speed test.
import test from "node:test";
import assert from "node:assert/strict";
import {loadSpec, validateSpec, ACTIONS} from "../src/spec.js";
import {speedTest} from "../src/speedtest.js";
import {modemStatus} from "../src/wan.js";
import {adslDown} from "../src/wan-line.js";
import {encodeFrame, wireLength} from "../src/pcap.js";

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

test("PPP on a serial line asks for the password it is told to", () => {
  const spec = password => ({version: 1, nodes: [
    {name: "A", kind: "router", model: "R2", ifaces: {"Serial0/1/0": "10.0.0.1/30"}, clockRate: {"Serial0/1/0": 64000}, encapsulation: {"Serial0/1/0": "ppp"},
      ppp: {"Serial0/1/0": {authentication: "chap", peers: {B: "secret"}}}},
    {name: "B", kind: "router", model: "R2", hostname: "B", ifaces: {"Serial0/1/0": "10.0.0.2/30"}, encapsulation: {"Serial0/1/0": "ppp"},
      ppp: {"Serial0/1/0": {chap: {password}}}}],
    links: [["A:Serial0/1/0", "B:Serial0/1/0", 1, {cable: "serial", dce: "A:Serial0/1/0"}]]});
  assert.equal(loadSpec(spec("secret")).linkStatus()[0].up, true);
  const refused = loadSpec(spec("other")).linkStatus()[0];
  assert.equal(refused.up, false);
  assert.match(refused.reason, /CHAP/);
});
