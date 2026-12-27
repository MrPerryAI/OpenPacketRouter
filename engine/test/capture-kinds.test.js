// Capture files for tunnels, encryption, key exchange, voice, authentication and fragments: what Wireshark or tcpdump reads from them
// is what the simulator sent, and the counters measure the same number of bytes the file holds.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {createHash} from "node:crypto";
import {execFileSync, spawnSync} from "node:child_process";
import {pcapFile, encodeFrame, wireLength} from "../src/pcap.js";
import {frameBytes} from "../src/link.js";
import {SCENARIOS} from "./capture-kinds-scenarios.js";

const tcpdump = spawnSync("tcpdump", ["--version"]).status === 0;
const known = new Map();
const frames = name => known.get(name) ?? known.set(name, SCENARIOS[name]()).get(name);
function decode(list) {
  const {bytes} = pcapFile(list.map(x => ({time: x.time, frame: x.frame})));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kinds-")), file = path.join(dir, "a.pcap");
  fs.writeFileSync(file, bytes);
  const text = execFileSync("tcpdump", ["-nn", "-vv", "-e", "-r", file], {encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"]});
  fs.rmSync(dir, {recursive: true});
  return text;
}
const bytesOf = x => encodeFrame(x.frame);
const u16 = (b, at) => b[at] * 256 + b[at + 1];
/** Where the IPv4 header starts in a written Ethernet frame. */
const ipAt = b => u16(b, 12) === 0x8100 ? 18 : 14;
const of = (name, pick) => { const found = frames(name).filter(x => x.frame.ip && pick(x.frame.ip, x.frame)); assert.ok(found.length, `${name}: no such frame`); return found; };

for (const name of Object.keys(SCENARIOS)) test(`${name}: the file's lengths are the counters' lengths`, () => {
  for (const x of frames(name)) if (x.frame.type !== "802.11") assert.equal(wireLength(x.live), bytesOf(x).length, JSON.stringify(x.frame).slice(0, 300));
});

test("IPv4 frames are as long in a capture as the shaper and the tunnel MTU arithmetic take them to be", () => {
  // routing and gateway protocols have their own size estimates in link.js
  const estimated = p => ["eigrp", "vrrp", "hsrp", "ospf"].includes(p.proto) || (p.gre?.inner && estimated(p.gre.inner)) || (p.proto === "icmp" && p.icmp?.type !== 0 && p.icmp?.type !== 8)
    || p.udp?.size === undefined && p.proto === "udp";
  for (const name of Object.keys(SCENARIOS)) for (const x of frames(name)) if (x.frame.type === "ipv4" && !estimated(x.live.ip))
    assert.equal(bytesOf(x).length, frameBytes(x.live), `${name}: ${JSON.stringify(x.frame).slice(0, 300)}`);
});

test("GRE is written as GRE, with its key and the packet it carries", {skip: !tcpdump}, () => {
  const text = decode(frames("GRE with a key and keepalives"));
  assert.match(text, /GREv0, Flags \[key present\], key=0x7/);
  assert.match(text, /key=0x7[\s\S]{0,400}10\.1\.0\.10[\s\S]{0,100}10\.2\.0\.10[\s\S]{0,100}ICMP echo request/);
  assert.match(text, /OSPFv2, Hello/);
  // a keepalive's reply really does say protocol type 0, which tcpdump has no name for
  assert.match(text, /proto unknown \(0x0000\), length/);
  assert.doesNotMatch(text.replaceAll("proto unknown (0x0000)", "keepalive reply"), /proto unknown|proto 253|bad |incorrect|truncated|invalid/i);
});

test("the DSCP of voice and call control is in the IP header, and its priority in the VLAN tag", () => {
  const voice = of("Phones and a call", ip => ip.udp?.payload?.rtp), call = of("Phones and a call", ip => ip.tcp?.data?.sccp);
  for (const [list, dscp, pcp] of [[voice, 46, 5], [call, 24, 3]]) for (const x of list) {
    const b = bytesOf(x);
    assert.equal(b[ipAt(b) + 1] >> 2, dscp);
    if (x.frame.pcp !== undefined) { assert.equal(x.frame.pcp, pcp); assert.equal(b[14] >> 5, pcp); assert.equal(u16(b, 14) & 0xfff, x.frame.vlan); }
  }
  assert.ok(voice.some(x => x.frame.pcp === 5), "a tagged voice frame");
});

test("voice is written as RTP", () => {
  for (const x of of("Phones and a call", ip => ip.udp?.payload?.rtp)) {
    const b = bytesOf(x), rtp = ipAt(b) + 28, sent = x.frame.ip.udp.payload.rtp;
    assert.equal(b[rtp], 0x80); assert.equal(b[rtp + 1], 0);
    assert.equal(u16(b, rtp + 2), sent.seq & 0xffff);
    assert.equal(u16(b, rtp + 10), sent.call & 0xffff);
    assert.equal(b.length - rtp, x.frame.ip.udp.size);
  }
});

test("a signed OSPF packet carries its authentication type, and the password or the digest", {skip: !tcpdump}, () => {
  const simple = decode(frames("OSPF with a password"));
  assert.match(simple, /Authentication Type: simple \(1\)/);
  assert.match(simple, /Simple text password: pass1234/);
  const md5 = decode(frames("OSPF with MD5"));
  assert.match(md5, /Authentication Type: MD5 \(2\)/);
  assert.match(md5, /Key-ID: 7, Auth-Length: 16, Crypto Sequence Number/);
  for (const text of [simple, md5]) {
    assert.doesNotMatch(text, /Authentication Type: none|incorrect|invalid|truncated|bad /i);
    assert.match(text, /OSPFv2, Database Description/);
  }
  for (const x of of("OSPF with MD5", ip => ip.ospf)) {
    const b = bytesOf(x), at = ipAt(b) + 20;
    assert.equal(u16(b, ipAt(b) + 2) - 20 - u16(b, at + 2), 16, "the digest follows the OSPF packet");
    assert.equal(Buffer.from(b.slice(-16)).toString("hex"), x.frame.ip.ospf.auth.digest);
  }
});

test("database headers carry the options the router set", () => {
  const {ip} = of("OSPF with MD5", p => p.ospf?.type === "dd" && p.ospf.headers.length)[0].frame;
  const h = {...ip.ospf.headers[0], options: 0x22};
  const b = encodeFrame({type: "ipv4", src: "02:00:00:00:00:01", dst: "02:00:00:00:00:02", ip: {...ip, ospf: {...ip.ospf, headers: [h]}}});
  assert.equal(b[14 + 20 + 24 + 8 + 2], 0x22);
});

test("ESP is as long as the packet it hides, and holds nothing of it", () => {
  for (const name of ["IKEv1 and ESP", "GRE inside IPsec"]) for (const x of of(name, ip => ip.esp)) {
    const b = bytesOf(x), at = ipAt(b), esp = x.frame.ip.esp;
    assert.equal(u16(b, at + 2), 20 + 8 + esp.encryptedBytes + esp.integrityBytes);
    assert.ok(b.slice(at + 28).every(v => v === 0));
    assert.ok(b.slice(at + 28).length > 20);
    assert.equal(encodeFrame(x.live).length, b.length);
    assert.deepEqual([...encodeFrame(x.live)], [...b], "the live frame is written the same: its inside never reaches the file");
  }
});

test("IKE messages have their ISAKMP or IKEv2 header", {skip: !tcpdump}, () => {
  const v1 = decode(frames("IKEv1 and ESP"));
  assert.match(v1, /isakmp 1\.0 msgid [0-9a-f]+ cookie [0-9a-f]+->[0-9a-f]+: phase 1 [IR] ident/);
  assert.match(v1, /msgid 0*[1-9a-f][0-9a-f]* cookie \S+ phase 2\/others [IR] oakley-quick\[E\]/);
  const v2 = decode(frames("IKEv2 and ESP"));
  assert.match(v2, /isakmp 2\.0 .*ikev2_init\[I\]/);
  assert.match(v2, /ikev2_auth\[R\]/);
  const failed = decode(frames("IKE that fails"));
  assert.match(failed, /isakmp 1\.0/);
  for (const text of [v1, v2, failed]) assert.doesNotMatch(text, /invalid|truncated|bad udp|\[\|/i);
});

test("fragments are written as fragments of one datagram", {skip: !tcpdump}, () => {
  const all = of("GRE with a key and keepalives", ip => ip.frag);
  for (const x of all) {
    const b = bytesOf(x), at = ipAt(b), {frag} = x.frame.ip;
    assert.equal(u16(b, at + 2), 20 + frag.bytes);
    assert.equal(u16(b, at + 4), frag.id & 0xffff);
    assert.equal(u16(b, at + 6), (frag.more ? 0x2000 : 0) | (frag.offset >> 3));
  }
  // the pieces put together are the whole datagram, with a checksum that holds
  const first = all.find(x => x.frame.ip.proto === "icmp" && x.frame.ip.frag.offset === 0);
  const pieces = all.filter(x => x.from === first.from && x.frame.ip.frag.id === first.frame.ip.frag.id).sort((a, b) => a.frame.ip.frag.offset - b.frame.ip.frag.offset);
  const whole = pieces.flatMap(x => { const b = bytesOf(x); return [...b.slice(ipAt(b) + 20)]; });
  assert.equal(whole.length, first.frame.ip.frag.total);
  let sum = 0;
  for (let i = 0; i < whole.length; i += 2) sum += whole[i] * 256 + (whole[i + 1] ?? 0);
  while (sum >> 16) sum = (sum & 0xffff) + (sum >> 16);
  assert.equal(sum, 0xffff);
});

test("the access point's messages are a CAPWAP header over DTLS, with nothing readable inside", {skip: !tcpdump}, () => {
  for (const x of of("wlc-enterprise", ip => ip.udp?.payload?.apJoin)) {
    const b = bytesOf(x), at = ipAt(b) + 28;
    assert.deepEqual([...b.slice(at, at + 7)], [1, 0, 0, 0, 23, 0xfe, 0xfd]);
    assert.equal(b.length - at, x.frame.ip.udp.size);
  }
});

test("TCP headers have the lengths the simulator counts", () => {
  for (const x of of("Load balancer and web filter", ip => ip.tcp)) {
    const b = bytesOf(x), at = ipAt(b) + 20, flags = x.frame.ip.tcp.flags;
    assert.equal((b[at + 12] >> 4) * 4, flags === "S" || flags === "SA" ? 40 : flags[0] === "R" ? 20 : 32);
  }
});

test("an OSPF MD5 digest verifies against the bytes in the file, for every packet type", () => {
  const seen = new Set();
  for (const {frame} of frames("OSPF with MD5").filter(f => f.frame.ip?.proto === "ospf")) {
    const b = Buffer.from(encodeFrame(frame)), at = 14 + (b[14] & 15) * 4, end = at + b.readUInt16BE(at + 2), key = Buffer.alloc(16); key.write("pass1234");
    assert.deepEqual(b.subarray(end, end + 16), createHash("md5").update(Buffer.concat([b.subarray(at, end), key])).digest(), frame.ip.ospf.type);
    seen.add(frame.ip.ospf.type);
  }
  assert.equal(seen.size, 5);
});

test("a tunnel's outer header carries the priority of the packet inside", () => {
  for (const [name, proto] of [["GRE with a key and keepalives", "gre"], ["GRE inside IPsec", "esp"]]) {
    const outer = frames(name).filter(f => f.frame.ip?.proto === proto).map(f => f.live.ip), inside = p => p.gre?.inner ?? p.esp?.inner;
    const routing = outer.filter(p => { let q = inside(p); while (q && inside(q)) q = inside(q); return q?.proto === "ospf"; });
    assert.ok(routing.length); assert.ok(routing.every(p => p.dscp === 48), name);
  }
});

test("VTP is written so that tcpdump reads the domain, the revision and the VLANs", {skip: !tcpdump}, () => {
  const text = decode(frames("VLAN sharing"));
  assert.match(text, /VTPv1, Message Summary advertisement \(0x01\)/);
  assert.match(text, /VTPv1, Message Subset advertisement \(0x02\)/);
  assert.match(text, /VTPv1, Message Advertisement request \(0x03\)/);
  assert.match(text, /Domain name: lab/);
  assert.match(text, /Config Rev 4/);
  assert.match(text, /VLAN info status Operational, type Ethernet, VLAN-id 10, MTU 1500, SAID 0x000186aa, Name sales/);
  assert.match(text, /VLAN info status Suspended, type Ethernet, VLAN-id 20/);
  assert.doesNotMatch(text, /invalid|truncated|\[\|/i);
});
