// IPsec in Studio: IKE and ESP have their own kinds, the inspector shows what an observer can read, and a paused ping is followed through ESP.
import test from "node:test";
import assert from "node:assert/strict";
import {frameKind, describeFrame} from "../../studio/src/sim.js";
import {decodeStep} from "../../studio/src/pdu.js";
import {processing} from "../../engine/src/layers.js";
import {innerPacket} from "../../engine/src/gre.js";
import {KINDS, kindName} from "../../studio/src/constants.js";

const eth = ip => ({type: "ipv4", src: "02:00:00:00:00:01", dst: "02:00:00:00:00:02", ip});
const inner = {src: "10.1.0.10", dst: "10.2.0.10", ttl: 63, proto: "icmp", icmp: {type: 8, code: 0, id: 1, seq: 1}};
const esp = eth({src: "203.0.113.1", dst: "198.51.100.1", ttl: 64, proto: "esp", esp: {spi: 0x1001, seq: 3, mode: "tunnel", block: 16, iv: 16, icv: 12, inner}});
const ike = (over = {}) => eth({src: "203.0.113.1", dst: "198.51.100.1", ttl: 64, proto: "udp",
  udp: {sport: 500, dport: 500, size: 108, payload: {ike: {version: 1, exchange: "main", message: 5, ispi: 7, encrypted: true, auth: "0badc0de", ...over}}}});
const cards = f => decodeStep({frame: f, from: "R1", fromIf: "eth1", to: "ISP", toIf: "eth0", link: 0, t: 0, arrive: 0.001}, {links: [["R1:eth1", "ISP:eth0"]]});

test("ESP has its own kind and never shows what is inside", () => {
  assert.equal(frameKind(esp), "esp"); assert.ok(KINDS.includes("esp")); assert.equal(kindName("esp"), "ESP");
  assert.equal(describeFrame(esp), "ESP 203.0.113.1 → 198.51.100.1, SPI 0x00001001, sequence 3, encrypted, TTL 64");
  const c = cards(esp);
  assert.deepEqual(c.map(x => x.title), ["Layer 1 · Cable and port", "Layer 2 · Ethernet II", "Layer 3 · IPv4 (outer)", "ESP"]);
  const text = JSON.stringify([c, processing(esp, {fromKind: "router", toKind: "router", from: "R1", to: "ISP"})]);
  assert.doesNotMatch(text, /10\.1\.0\.10|10\.2\.0\.10|echo/i);
  assert.equal(Object.fromEntries(c[3].rows)["SPI"], "0x00001001");
});

test("IKE messages are named, and the proof of the key is never shown", () => {
  assert.equal(frameKind(ike()), "ike"); assert.ok(KINDS.includes("ike")); assert.equal(kindName("ike"), "IKE");
  assert.match(describeFrame(ike()), /^ISAKMP main mode message 5: 203\.0\.113\.1 → 198\.51\.100\.1, TTL 64/);
  const c = cards(ike());
  assert.equal(c.at(-1).title, "ISAKMP main mode message 5");
  assert.doesNotMatch(JSON.stringify([c, processing(ike(), {fromKind: "router", toKind: "router"})]), /0badc0de/);
  const offer = cards(ike({message: 1, encrypted: false, auth: undefined, proposals: [{priority: 10, encryption: "aes-256", hash: "sha256", authentication: "pre-share", group: 14, lifetime: 3600}]}));
  assert.match(JSON.stringify(offer), /aes-256, sha256, pre-share, group 14/);
});

test("following a ping goes into ESP and out again", () => {
  assert.equal(innerPacket(esp.ip), inner);
});

test("ESP notes hide tunnel neighbors and protected networks", async () => {
  const {wireNotes} = await import("../../studio/src/sim.js");
  assert.deepEqual(wireNotes(esp, [{detail: "OSPF neighbor 172.16.1.2"}, {detail: "up for 10.2.0.0/24"}]), []);
});

test("the sending explanation hides even a repeated ESP decision", async () => {
  const {sendingFallback, decisions} = await import("../../studio/src/pdu.js");
  assert.deepEqual(decisions({steps: [{frame: esp, action: 0, notes: []}], actions: [{tail: [{detail: "10.2.0.0/24"}]}]}, 0), []);
  assert.equal(sendingFallback({frame: esp}, true), "The contents are encrypted, so the simulator does not show what is inside.");
  assert.equal(sendingFallback({}), "No sending decision was recorded for this frame.");
});
