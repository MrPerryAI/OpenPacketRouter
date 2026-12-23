import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {execFileSync, spawnSync} from "node:child_process";
import {pcapFile, encodeFrame} from "../src/pcap.js";
import {lab, start, after, act} from "./monitor-helpers.js";

const tcpdump = spawnSync("tcpdump", ["--version"]).status === 0;

test("a capture is a pcap file another reader understands", {skip: !tcpdump}, () => {
  const net = start(), frames = [];
  net.taps.add((node, ifname, f) => frames.push({t: net.time, frame: structuredClone(f)}));
  after(net, 1);
  act(net, {do: "ping", src: "PC", dst: "10.0.1.20"});
  act(net, {do: "snmp", src: "PC", dst: "10.0.0.1", community: "netops", oid: "sysName"});
  act(net, {do: "tcp", src: "PC", dst: "10.0.1.20", port: 7});
  const {bytes, written, skipped} = pcapFile(frames);
  assert.equal(skipped, 0);
  assert.equal(written, frames.length);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pcap-")), "a.pcap");
  fs.writeFileSync(file, bytes);
  const text = execFileSync("tcpdump", ["-nn", "-v", "-r", file], {encoding: "utf8", stdio: ["ignore", "pipe", "ignore"]});
  assert.match(text, /ICMP echo request/);
  assert.match(text, /ARP, .*Request who-has/);
  assert.match(text, /C="netops" \{ GetRequest/);
  assert.doesNotMatch(text, /bad cksum|truncated|\[\|/);
  fs.rmSync(path.dirname(file), {recursive: true});
});

test("unknown kinds never throw and never write fields the capture cannot show", () => {
  const secret = {type: "ipv4", src: "02:00:00:00:00:01", dst: "02:00:00:00:00:02", ip: {src: "1.1.1.1", dst: "2.2.2.2", ttl: 5, proto: "esp", esp: {spi: 1, seq: 2, inner: {data: "TOPSECRET"}}}};
  const odd = {type: "mystery", src: "02:00:00:00:00:01", dst: "02:00:00:00:00:02", note: "TOPSECRET"};
  const {bytes} = pcapFile([{t: 0, frame: secret}, {t: 1, frame: odd}, {t: 2, frame: {type: "ipv4", ip: {proto: "udp"}}}]);
  assert.ok(!Buffer.from(bytes).includes("TOPSECRET"));
  assert.ok(encodeFrame(secret).length >= 34);
});
