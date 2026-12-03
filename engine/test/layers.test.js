import test from "node:test";
import assert from "node:assert/strict";
import {processing} from "../src/index.js";

const text = side => side.map(l => `${l.layer}:${l.lines.join(" ")}`).join("\n");
const mac = n => `02:00:00:00:00:0${n}`;

test("ARP request: the sender broadcasts, a switch only floods it, the target host answers", () => {
  const f = {src: mac(1), dst: "ff:ff:ff:ff:ff:ff", type: "arp", arp: {op: "request", sha: mac(1), spa: "10.0.0.1", tha: "00:00:00:00:00:00", tpa: "10.0.0.2"}};
  const sw = processing(f, {from: "PC1", to: "SW1", fromKind: "host", toKind: "switch"});
  assert.match(text(sw.out), /asks everyone on this LAN/);
  assert.match(text(sw.in), /learns .* floods the broadcast .* does not read the ARP payload/s);
  const host = processing(f, {from: "SW1", to: "PC2", fromKind: "switch", toKind: "host"});
  assert.match(text(host.in), /if 10\.0\.0\.2 is mine, I answer/);
});

test("ICMP echo through a router: the router decides at layer 3 and does not open layer 4; the host does", () => {
  const f = {src: mac(1), dst: mac(2), type: "ipv4", ip: {src: "10.0.0.1", dst: "10.1.0.5", ttl: 64, proto: "icmp", icmp: {type: 8, code: 0, id: 1, seq: 1}}};
  const r = processing(f, {from: "PC1", to: "R1", fromKind: "host", toKind: "router"});
  assert.match(text(r.in), /3:.*longest-prefix|3:.*routing table/s); assert.match(text(r.in), /does not open the layer 4 header/);
  const h = processing(f, {from: "R1", to: "SRV", fromKind: "router", toKind: "server"});
  assert.match(text(h.in), /echo reply/);
});

test("UDP, TCP, DHCP, DNS and STP each get their own layer 4 / 7 / 2 description", () => {
  const udp = (sport, dport, payload) => ({src: mac(1), dst: "ff:ff:ff:ff:ff:ff", type: "ipv4", ip: {src: "0.0.0.0", dst: "255.255.255.255", ttl: 64, proto: "udp", udp: {sport, dport, payload}}});
  assert.match(text(processing(udp(68, 67, {dhcp: "discover"}), {fromKind: "host", toKind: "server"}).out), /DHCP DISCOVER.*broadcasts it because the client has no address/s);
  assert.match(text(processing(udp(5000, 53, {q: "a.b"}), {fromKind: "host", toKind: "server"}).in), /name server looks the name up/);
  const tcp = {src: mac(1), dst: mac(2), type: "ipv4", ip: {src: "10.0.0.1", dst: "10.0.0.2", ttl: 64, proto: "tcp", tcp: {sport: 4000, dport: 80, flags: "S", len: 0}}};
  assert.match(text(processing(tcp, {fromKind: "host", toKind: "server"}).in), /listener on that port accepts the connection/);
  const bpdu = {src: mac(1), dst: "01:80:c2:00:00:00", type: "bpdu", bpdu: {root: [32768, mac(1)], cost: 0}};
  assert.match(text(processing(bpdu, {fromKind: "switch", toKind: "switch"}).in), /spanning-tree process/);
  assert.match(text(processing(bpdu, {fromKind: "switch", toKind: "host"}).in), /ignored/);
});

test("a lost frame stops at layer 1 on the receiving side", () => {
  const f = {src: mac(1), dst: mac(2), type: "ipv4", ip: {src: "10.0.0.1", dst: "10.0.0.2", ttl: 64, proto: "icmp", icmp: {type: 8}}};
  const p = processing(f, {from: "A", to: "B", fromKind: "host", toKind: "host", lost: true});
  assert.equal(p.in.length, 1); assert.match(text(p.in), /lost on the cable/);
});

test("a switch relays a frame (layer 2 only) and a routing protocol's link-local multicast is never routed", () => {
  const hello = {src: mac(3), dst: "01:00:5e:00:00:05", type: "ipv4", ip: {src: "10.0.0.3", dst: "224.0.0.5", ttl: 1, proto: "ospf", ospf: {type: "hello"}}};
  const relay = processing(hello, {from: "SW", to: "R2", fromKind: "switch", toKind: "router"});
  assert.deepEqual(relay.out.map(l => l.layer), [1, 2], "a switch has nothing to say about layers 3 to 7");
  assert.match(text(relay.out), /sends the frame on unchanged/);
  assert.match(text(relay.in), /link-local multicast group: it is never routed/);
});
