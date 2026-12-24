import test from "node:test";
import assert from "node:assert/strict";
import {Network, tftpCopy, decodeTftp, ping} from "../src/index.js";
import {lossModel} from "../src/link.js";
import {applySpec} from "../src/spec.js";

const addr = "192.0.2.2";
const clientAddress = "192.0.2.1";
const spec = () => ({
  nodes: [
    {name: "A", kind: "host", ifaces: {eth0: `${clientAddress}/24`}},
    {name: "S", kind: "server", ifaces: {eth0: `${addr}/24`}, services: {tftp: {files: {
      empty: "", short: "config café\n", exact: {size: 512}, multi: {hex: "ff0010".repeat(400)},
    }}}},
  ],
  links: [["A:eth0", "S:eth0"]],
});

function capture(net) {
  const seen = [];
  net.taps.add((node, _, frame) => {
    const udp = frame.ip?.udp;
    if (udp?.payload?.tftp !== undefined) {
      assert.equal(udp.size, udp.payload.tftp.length);
      seen.push({node: node.name, sport: udp.sport, dport: udp.dport, time: net.time, ...decodeTftp(udp.payload.tftp)});
    }
  });
  return seen;
}

test("TFTP reads use one transfer port, octet bytes and a short final DATA", () => {
  for (const [name, lengths] of [["empty", [0]], ["short", [13]], ["exact", [512, 0]], ["multi", [512, 512, 176]]]) {
    const original = spec(), net = Network.fromSpec(original), packets = capture(net);
    const got = tftpCopy(net, "A", addr, name);
    assert.deepEqual(got, {ok: true, bytes: lengths.reduce((a, b) => a + b), file: original.nodes[1].services.tftp.files[name]});
    const [request, reply] = packets;
    assert.deepEqual([request.op, request.dport, request.name, request.mode], [1, 69, name, "octet"]);
    assert.notEqual(reply.sport, 69);
    assert.equal(reply.dport, request.sport);
    assert.deepEqual(packets.slice(1).map(p => p.op), lengths.flatMap(() => [3, 4]));
    assert.deepEqual(packets.filter(p => p.op === 3).map(p => p.data.length), lengths);
    assert.deepEqual(packets.slice(1).map(p => p.block), lengths.flatMap((_, i) => [i + 1, i + 1]));
    assert.ok(packets.filter(p => p.node === "S").every(p => p.sport === reply.sport));
    assert.ok(packets.slice(1).filter(p => p.node === "A").every(p => p.dport === reply.sport));
  }
});

test("TFTP writes are committed once and preserve the uploaded bytes", () => {
  const original = spec(), net = Network.fromSpec(original), packets = capture(net);
  const file = {hex: "ff12".repeat(256)};
  assert.deepEqual(tftpCopy(net, "A", addr, "new.bin", {file}), {ok: true, bytes: 512});
  assert.deepEqual(packets.map(p => [p.op, p.block]), [[2, undefined], [4, 0], [3, 1], [4, 1], [3, 2], [4, 2]]);
  assert.deepEqual(net.spec.nodes[1].services.tftp.files["new.bin"], file);
  assert.equal(Object.hasOwn(original.nodes[1].services.tftp.files, "new.bin"), false);
  assert.equal(tftpCopy(net, "A", addr, "new.bin", {file: "other"}).ok, true);
  assert.deepEqual(tftpCopy(net, "A", addr, "new.bin").file, "other");
  assert.equal(tftpCopy(net, "A", addr, "missing.txt").code, 1);
});

test("a client retries with its original TID after the simulated link drops an RRQ", () => {
  const net = Network.fromSpec(spec()), packets = capture(net);
  assert.equal(ping(net, "A", addr).ok, true);
  const loss = lossModel(net, "A:eth0", {toBad: 1, toGood: 0, inGood: 1, inBad: 0});
  const start = net.time;
  assert.equal(tftpCopy(net, "A", addr, "short").ok, true);
  const request = packets.find(p => p.op === 1);
  assert.ok(request.time >= start + 1 && request.time < start + 1.01);
  assert.equal(request.sport, packets.at(-1).sport);
  assert.equal(loss.dropped, 1);
});

test("loss of a final upload ACK results in duplicate DATA and another ACK", () => {
  const net = Network.fromSpec(spec()), packets = capture(net);
  net.listeners.add((node, ip) => {
    if (node.name === "S" && decodeTftp(ip.udp?.payload?.tftp)?.op === 3 && !node.droppedAck) {
      node.droppedAck = true;
      net.setLink("S:eth0", false);
      net._after(0.25, () => net.setLink("S:eth0", true));
    }
  });
  assert.deepEqual(tftpCopy(net, "A", addr, "new", {file: "data"}), {ok: true, bytes: 4});
  assert.deepEqual(packets.map(p => [p.op, p.block]), [[2, undefined], [4, 0], [3, 1], [3, 1], [4, 1]]);
  assert.equal(net.node("S").services.tftp.files.new, "data");
});

test("timed-out upload leaves no incomplete file", () => {
  const net = Network.fromSpec(spec());
  net.listeners.add((node, ip) => {
    if (node.name === "S" && decodeTftp(ip.udp?.payload?.tftp)?.op === 3) net.setLink("S:eth0", false);
  });
  assert.deepEqual(tftpCopy(net, "A", addr, "partial", {file: {size: 513}}), {ok: false, error: "Transfer timed out"});
  assert.equal(Object.hasOwn(net.node("S").services.tftp.files, "partial"), false);
  net.run(net.time + 11);
  assert.equal(net.node("S").tftpWrites.size, 0);
});

test("TFTP uses routed frames and a transit ACL can deny it", () => {
  const top = spec();
  top.nodes[0].gw = "192.0.2.254";
  top.nodes[1].ifaces.eth0 = "198.51.100.2/24";
  top.nodes[1].gw = "198.51.100.254";
  top.nodes.push({name: "R", kind: "router", ifaces: {west: "192.0.2.254/24", east: "198.51.100.254/24"}});
  top.links = [["A:eth0", "R:west"], ["R:east", "S:eth0"]];
  const net = Network.fromSpec(top), packets = capture(net);
  assert.equal(tftpCopy(net, "A", "198.51.100.2", "short").ok, true);
  net.settle();
  assert.equal(packets.filter(p => p.node === "R").length, 3);
  const blocked = structuredClone(top);
  blocked.nodes[2].acl = {lists: {BLOCK: [
    {action: "deny", proto: "udp", src: "any", dst: "any", dport: 69},
    {action: "permit", proto: "ip", src: "any", dst: "any"},
  ]}, bind: {east: {out: "BLOCK"}}};
  assert.equal(applySpec(net, blocked).ok, true);
  assert.equal(tftpCopy(net, "A", "198.51.100.2", "short").ok, false);
  assert.ok(net.trace.some(e => e.event === "acl-deny"));
});

test("editing or stopping TFTP keeps the node online and keeps its files", () => {
  const net = Network.fromSpec(spec()), server = net.node("S");
  const next = spec();
  next.nodes[1].services.tftp.enabled = false;
  assert.deepEqual(applySpec(net, next).swapped, []);
  assert.equal(net.node("S"), server);
  assert.equal(tftpCopy(net, "A", addr, "short").error, "Transfer timed out");
  assert.deepEqual(server.services.tftp.files, next.nodes[1].services.tftp.files);
});

test("a packet from a different transfer port gets an Unknown transfer ID error", () => {
  const net = Network.fromSpec(spec()), packets = capture(net);
  const impostor = 45000, server = net.node("S");
  server.sockets.add(impostor);
  net.taps.add((node, _, frame) => {
    const udp = frame.ip?.udp, tftp = decodeTftp(udp?.payload?.tftp);
    if (node.name !== "A" || tftp?.op !== 4 || tftp.block !== 1) return;
    const wire = "\0\x03\0\x02wrong file";
    server.sendIp({dst: clientAddress, ttl: 64, proto: "udp",
      udp: {sport: impostor, dport: udp.sport, size: wire.length, payload: {tftp: wire}}});
  });
  assert.deepEqual(tftpCopy(net, "A", addr, "multi").file, spec().nodes[1].services.tftp.files.multi);
  assert.ok(packets.some(p => p.op === 5 && p.code === 5 && p.dport === impostor));
});
