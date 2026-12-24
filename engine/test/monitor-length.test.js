// The counters work out a frame's length without building it (pcap.js wireLength). This holds that to what the encoder writes, for every frame
// the examples and labs put on a cable, and checks that a network nobody monitors or captures never runs an encoder.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import inspector from "node:inspector/promises";
import {Network} from "../src/network.js";
import {ACTIONS} from "../src/spec.js";

const root = new URL("../../", import.meta.url);
const read = path => JSON.parse(fs.readFileSync(new URL(path, root)));
const examples = () => fs.readdirSync(new URL("examples/", root)).filter(n => fs.existsSync(new URL(`examples/${n}/spec.json`, root))).sort();

/** Every example as it starts, runs for a while and does its actions; every lab (its examples folder is the start) again as answered. */
async function everyFrame(see) {
  const run = (net, name) => {
    (net.taps ||= new Set()).add((node, port, f) => see(f, name));
    try {
      net.run(net.time + 90);
      const file = new URL(`examples/${name}/actions.json`, root);
      if (fs.existsSync(file)) for (const a of JSON.parse(fs.readFileSync(file))) { try { ACTIONS[a.do].run(net, a); net.settle(1); } catch { /* an action of another kind of run */ } }
    } catch (e) { if (!/event limit/.test(e.message)) throw e; }   // loop-no-stp storms on purpose
  };
  for (const name of examples()) run(Network.fromSpec(read(`examples/${name}/spec.json`)), name);
  const {loadDefs, freshBackend, applyConfig} = await import("../../tools/ccna-labs/lib.mjs");
  const {createSession} = await import("../../cli/src/index.js");
  for (const def of await loadDefs()) {
    const backend = freshBackend(def), seen = new WeakSet();
    const tap = () => { const net = backend.network(); if (net && !seen.has(net)) { seen.add(net); (net.taps ||= new Set()).add((node, port, f) => see(f, def.id)); } return net; };
    tap(); applyConfig(def.answer, backend); const net = tap(); net.run(net.time + 90);
    for (const c of def.checks || []) { const s = createSession(backend, c.device); s.exec("enable"); s.exec(c.command); tap(); }
  }
}

test("the length function agrees with the encoder for every frame of every example and lab", async () => {
  const {encodeFrame, wireLength} = await import("../src/pcap.js");
  const wrong = new Map(), tried = new Map();
  await everyFrame((f, where) => {
    if (f.type === "802.11") return;
    // the first few hundred of a shape are enough: a storm or a test stream repeats one frame
    const p = f.ip || f.ip6, shape = `${where} ${f.type} ${p?.proto} ${p?.ospf?.type ?? p?.ospf6?.type ?? p?.eigrp?.op ?? p?.icmp?.type ?? ""}`, n = tried.get(shape) || 0;
    if (n > 300) return;
    tried.set(shape, n + 1);
    const length = wireLength(f), encoded = encodeFrame(f).length;
    if (length !== encoded) wrong.set(shape, `${length} for ${encoded}`);
  });
  assert.deepEqual([...wrong], []);
  assert.ok(tried.size > 200, `only ${tried.size} shapes seen`);
});

// Counted by V8 itself, so nothing in the sources exists for this test and the result does not depend on how fast the machine is.
test("no encoder runs while a network without monitoring or capture runs", async () => {
  const session = new inspector.Session();
  session.connect();
  await session.post("Profiler.enable");
  await session.post("Profiler.startPreciseCoverage", {callCount: true, detailed: false});
  for (const name of ["ospf-areas", "eigrp-failover", "rip-chain", "ripng-chain", "bgp-paths", "stp-topology-change", "hsrp-gateway", "lacp-channel", "lldp-neighbors", "srwe-09-cdp-lldp", "dhcp-dns-web"]) {
    const net = Network.fromSpec(read(`examples/${name}/spec.json`));
    net.run(net.time + 60);
  }
  const {result} = await session.post("Profiler.takePreciseCoverage");
  session.disconnect();
  const measuring = /Length$|^$|^(isSerial|sum|count|udpBytes|tcpBytes|option|hexes|lsaHeader|lacpdu|lldp|eapol|cdp|dtp)$/;
  const ran = [];
  let measured = 0;
  for (const script of result) {
    const file = /engine\/src\/(wire-bytes|wire-routing|wire-link|pcap|snmp|netflow)\.js$/.exec(script.url)?.[1];
    if (!file) continue;
    for (const fn of script.functions) {
      if (!fn.ranges[0].count) continue;
      if (file === "pcap" && fn.functionName === "wireLength") measured = fn.ranges[0].count;
      const encoder = file === "snmp" || file === "netflow" ? /^encode/.test(fn.functionName)
        : file === "pcap" ? !measuring.test(fn.functionName) : !(/Length$|^$|^(sum|count|lsaHeader|copyHeader|newerChecksum)$/.test(fn.functionName));
      if (encoder) ran.push(`${file}.js ${fn.functionName} x${fn.ranges[0].count}`);
    }
  }
  assert.ok(measured > 100, "the counters were counting");
  assert.deepEqual(ran, []);
});

test("spanning tree and ARP frames really are all of the smallest size, as the counters take them to be", async () => {
  const {wireLength} = await import("../src/pcap.js");
  for (const vlan of [undefined, 10]) for (const f of [{type: "arp"}, {type: "bpdu", bpdu: {}}, {type: "bpdu", bpdu: {version: 2}}, {type: "bpdu", bpdu: {tcn: true}}])
    assert.ok(wireLength({...f, ...(vlan ? {vlan} : {})}) <= 60);
});
