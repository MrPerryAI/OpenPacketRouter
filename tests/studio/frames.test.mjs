import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {loadSpec, ACTIONS} from "../../engine/src/spec.js";
import {cloneFrame, describeFrame, frameKind, snapshotDevices} from "../../studio/src/sim.js";
import {decodeStep} from "../../studio/src/pdu.js";
import {encode} from "../../engine/src/mqtt.js";

const read = path => JSON.parse(fs.readFileSync(new URL("../../" + path, import.meta.url)));
const chain = () => read("validate/ospf6/ospf6-chain.net");

test("every example and lab, plus the configured OSPFv3 chain, has clean frame descriptions", () => {
  function check(spec, actions) {
    const net = loadSpec(spec, {autoDhcp: !actions.some(a => a.do === "dhcp")});
    net.taps = new Set([(_, port, frame) => {
      const desc = describeFrame(frame);
      assert.doesNotMatch(desc, /undefined|NaN/, spec.name + " " + port + " " + desc);
    }]);
    for (const a of actions) {
      net.flushCaches();
      ACTIONS[a.do].run(net, a);
      net.settle(a.settle ?? 1);
    }
  }
  for (const dir of fs.readdirSync(new URL("../../examples/", import.meta.url), {withFileTypes: true})) {
    if (!dir.isDirectory()) continue;
    check(read(`examples/${dir.name}/spec.json`), read(`examples/${dir.name}/actions.json`));
  }
  check(chain(), [{do: "wait", seconds: 14}]);
});

test("OSPFv3 uses layer 3 and the device tables show the converged chain", () => {
  const net = loadSpec(chain()), seen = new Set();
  const names = {hello: "Hello", dd: "Database Description", lsr: "Link State Request", lsu: "Link State Update", ack: "Link State Acknowledgment"};
  net.taps = new Set([(_, port, frame) => {
    const o = frame.ip6?.ospf6;
    if (!o || seen.has(o.type)) return;
    seen.add(o.type);
    assert.equal(frameKind(frame), "ospf6");
    const label = "OSPFv3 " + names[o.type];
    assert.ok(describeFrame(frame).includes(label));
    const card = decodeStep({frame: cloneFrame(frame)}).find(c => c.id === "ippay");
    assert.equal(card.layer, 3);
    assert.ok(card.title.includes(label));
    assert.equal(Object.fromEntries(card.rows).routerId, o.routerId);
  }]);
  net.run(14);
  assert.deepEqual(seen, new Set(Object.keys(names)));
  const o = snapshotDevices(net).R1.ospf6;
  assert.equal(o.neighbors[0].state, "Full");
  assert.ok(o.interfaces.some(i => i.dr !== i.bdr && i.cost > 0));
  assert.equal(o.routes.find(r => r.network === "2001:db8:3::/64").cost, 30);
});

test("BGP messages retain the TCP card and plain port 179 traffic stays TCP", () => {
  const net = loadSpec(read("examples/bgp-paths/spec.json")), seen = new Set();
  function check(frame) {
    const m = frame.ip?.tcp?.data?.bgp;
    if (!m || seen.has(m.type)) return;
    seen.add(m.type);
    assert.equal(frameKind(frame), "bgp");
    const label = "BGP " + m.type.toUpperCase();
    assert.ok(describeFrame(frame).includes(label));
    const cards = decodeStep({frame});
    assert.ok(cards.some(c => c.layer === 4 && c.title.includes("TCP")));
    const app = cards.find(c => c.layer === 7);
    assert.ok(app.title.includes(label));
    assert.equal(Object.fromEntries(app.rows).type, m.type);
  }
  net.taps = new Set([(_, port, frame) => check(frame)]);
  net.run(25);
  const tcp = {sport: 179, dport: 50000, flags: "A"};
  const frame = {type: "ipv4", ip: {proto: "tcp", src: "10.0.0.1", dst: "10.0.0.2", ttl: 1, tcp}};
  assert.equal(frameKind(frame), "tcp");
  tcp.data = {bgp: {type: "notification", code: 2, sub: 2}};
  check(frame);
  assert.match(describeFrame(frame), /NOTIFICATION code 2, subcode 2/);
  assert.deepEqual(seen, new Set(["open", "update", "keepalive", "notification"]));
});

test("unhandled IPv6 protocols use their own name", () => {
  const desc = describeFrame({type: "ipv6", ip6: {proto: "gre", src: "::1", dst: "::2", hl: 64}});
  assert.match(desc, /GRE/);
  assert.doesNotMatch(desc, /ICMP|undefined|NaN/);
});

test("data sent as bytes is named after its port: MQTT, Modbus, SSH, or plain data", () => {
  const layer = (dport, data, sport = 40000) => decodeStep({kind: "PA", frame: {src: "02:00:00:00:00:01", dst: "02:00:00:00:00:02", type: "ipv4", size: 100,
    ip: {src: "10.0.0.1", dst: "10.0.0.2", ttl: 64, proto: "tcp", tcp: {sport, dport, flags: "PA", seq: 1, ack: 1, data}}}}, {nodes: [], links: []}).find(l => l.id === "l7");
  const connect = [...encode({type: "CONNECT", clientId: "Motion1", username: "workshop", password: "Lamp-Light-24", keepAlive: 60, clean: true})];
  const mqtt = layer(1883, connect);
  assert.equal(mqtt.title, "Application · MQTT");
  assert.match(JSON.stringify(mqtt.rows), /CONNECT.*password sent in the clear/);
  const read = [0, 1, 0, 0, 0, 6, 1, 3, 0, 0, 0, 2];
  assert.equal(layer(502, read).title, "Application · Modbus TCP");
  assert.match(JSON.stringify(layer(502, read).rows), /Modbus request 1 to unit 1/);
  assert.match(JSON.stringify(layer(40000, [0, 1, 0, 0, 0, 7, 1, 3, 4, 0, 1, 0, 2], 502).rows), /Modbus reply 1/);
  assert.equal(layer(22, [1, 2]).title, "Application · SSH teaching payload");
  assert.equal(layer(9999, [1, 2]).title, "Application · data");
  assert.equal(layer(1883, [0]).text, "00");
});
