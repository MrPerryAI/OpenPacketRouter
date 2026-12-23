// Cable types (src/cable.js): the copper rule, media, fiber speed, console cables and serial WAN lines.
// These are TEACHING MODELS: Linux has no equivalent (a veth pair is always plugged in right, has no media and no HDLC), so there is
// no Linux validator for them. This file is what their correctness rests on; the Ethernet behaviour they sit next to is validated in validate/l3.
import test from "node:test";
import assert from "node:assert/strict";
import {Network, runActions, validateSpec, loadSpec, SpecError, frameBytes, analyzeCable, copperNeeds} from "../src/index.js";

const host = (name, ip, extra = {}) => ({name, kind: "host", ifaces: {eth0: ip}, ...extra});
const lan = (cable, extraA = {}, extraSw = {}) => ({
  nodes: [host("PC1", "10.0.0.1/24", extraA), {name: "SW1", kind: "switch", ...extraSw}, host("PC2", "10.0.0.2/24")],
  links: [["PC1:eth0", "SW1:p1", 1, {cable}], ["PC2:eth0", "SW1:p2", 1, {cable: "straight"}]],
});
const ping = spec => runActions(spec, [{do: "ping", src: "PC1", dst: "10.0.0.2"}], {trace: true})[0];

// ------------------------------------------------------------------ the copper rule

test("copper rule: different groups need straight, the same group crossover", () => {
  assert.equal(copperNeeds("host", "switch"), "straight");
  assert.equal(copperNeeds("router", "switch"), "straight");
  assert.equal(copperNeeds("server", "switch"), "straight");
  assert.equal(copperNeeds("switch", "switch"), "crossover");
  assert.equal(copperNeeds("host", "host"), "crossover");
  assert.equal(copperNeeds("router", "router"), "crossover");
  assert.equal(copperNeeds("host", "router"), "crossover");
});

test("the right cable works: the ping goes through", () => {
  const r = ping(lan("straight"));
  assert.equal(r.result.ok, true);
});

test("the wrong cable leaves the link down from the start, with a reason, and no frame crosses it", () => {
  const spec = lan("crossover");
  const v = validateSpec(spec);
  assert.equal(v.ok, true, "a wrong copper cable is not an error");
  assert.equal(v.warnings.length, 1);
  assert.match(v.warnings[0].message, /wrong cable: PC1:eth0–SW1:p1 needs straight-through \(host to switch\); crossover used/);
  assert.equal(v.warnings[0].path, "$.links[0][3].cable");
  const net = Network.fromSpec(spec);
  const l = net.links[0];
  assert.equal(l.up, false);
  assert.match(l.reason, /^wrong cable: PC1:eth0–SW1:p1 needs straight-through/);
  assert.equal(net.links[1].up, true); assert.equal(net.links[1].reason, null);
  const r = ping(spec);
  assert.equal(r.result.ok, false);
  assert.equal(Object.keys(r.frames).filter(k => k.startsWith("PC1:eth0>")).length, 0, "nothing leaves PC1");
});

test("switch to switch needs crossover; a straight cable between switches is down", () => {
  const spec = {nodes: [{name: "S1", kind: "switch"}, {name: "S2", kind: "switch"}], links: [["S1:p1", "S2:p1", 1, {cable: "straight"}], ["S1:p2", "S2:p2", 1, {cable: "crossover"}]]};
  const net = Network.fromSpec(spec);
  assert.match(net.links[0].reason, /needs crossover \(switch to switch\); straight-through used/);
  assert.equal(net.links[1].up, true);
});

test("autoMdix on either end makes any copper cable work (default is off)", () => {
  assert.equal(Network.fromSpec(lan("crossover", {autoMdix: true})).links[0].up, true);
  assert.equal(Network.fromSpec(lan("crossover", {}, {autoMdix: true})).links[0].up, true);
  assert.equal(Network.fromSpec(lan("crossover", {autoMdix: false})).links[0].up, false);
  assert.equal(ping(lan("crossover", {}, {autoMdix: true})).result.ok, true);
  assert.equal(validateSpec(lan("crossover", {autoMdix: true})).warnings.length, 0);
});

test("a cut cable can be restored, but a wrong cable stays down", () => {
  const net = Network.fromSpec(lan("crossover"));
  net.setLink("PC1:eth0", true);
  assert.equal(net.links[0].up, false);
  const ok = Network.fromSpec(lan("straight"));
  ok.setLink("PC1:eth0", false); assert.equal(ok.links[0].up, false);
  ok.setLink("PC1:eth0", true); assert.equal(ok.links[0].up, true);
});

test("a down link takes spanning tree and OSPF with it", () => {
  const sp = {nodes: [{name: "S1", kind: "switch", stp: {mac: "02:bb:00:00:00:01"}}, {name: "S2", kind: "switch", stp: {mac: "02:bb:00:00:00:02"}}],
    links: [["S1:p1", "S2:p1", 1, {cable: "straight"}]]};
  const [a] = runActions(sp, [{do: "wait", seconds: 5}]);
  assert.deepEqual(a.frames, {}, "no BPDU crosses a wrong cable");
});

test("linkStatus gives a front end each cable's state, reason, media and speed", () => {
  const st = Network.fromSpec(lan("crossover")).linkStatus();
  assert.equal(st[0].cable, "crossover"); assert.equal(st[0].media, "copper"); assert.equal(st[0].up, false);
  assert.match(st[0].reason, /wrong cable/); assert.equal(st[0].speed, null);
  assert.equal(st[1].up, true); assert.equal(st[1].reason, null);
});

test("an old spec (no cable, no media) is the auto cable and loads exactly as before", () => {
  const spec = {nodes: [host("A", "10.0.0.1/24"), host("B", "10.0.0.2/24")], links: [["A:eth0", "B:eth0"]]};
  const v = validateSpec(spec); assert.deepEqual([v.ok, v.errors, v.warnings], [true, [], []]);
  const l = Network.fromSpec(spec).links[0];
  assert.deepEqual([l.cable, l.media, l.up, l.reason, l.speed], ["auto", "copper", true, null, null]);
  assert.equal(runActions(spec, [{do: "ping", src: "A", dst: "10.0.0.2"}])[0].result.ok, true);
  const direct = lan("auto"); direct.links[0][3] = {};
  assert.equal(validateSpec(direct).warnings.length, 0);
});

// ------------------------------------------------------------------ media and fiber

const fiberLan = (extra = {}) => ({
  nodes: [{name: "S1", kind: "switch", media: {p9: "fiber"}}, {name: "S2", kind: "switch", media: {p9: "fiber"}}, host("A", "10.0.0.1/24"), host("B", "10.0.0.2/24")],
  links: [["S1:p9", "S2:p9", 1, {cable: "fiber", ...extra}], ["A:eth0", "S1:p1", 1, {cable: "straight"}], ["B:eth0", "S2:p1", 1, {cable: "straight"}]],
});

test("fiber needs fiber ports at both ends; copper cables need copper ports (spec errors)", () => {
  assert.equal(validateSpec(fiberLan()).ok, true);
  const noMedia = fiberLan(); delete noMedia.nodes[1].media;
  const v = validateSpec(noMedia);
  assert.equal(v.ok, false);
  assert.equal(v.errors[0].path, "$.links[0][3].cable");
  assert.match(v.errors[0].message, /a fiber cable needs a fiber port, but S2:p9 is copper/);
  const copperOnFiber = fiberLan(); copperOnFiber.links[1][3].cable = "crossover"; copperOnFiber.nodes[0].media = {p9: "fiber", p1: "fiber"};
  assert.match(validateSpec(copperOnFiber).errors.map(e => e.message).join("\n"), /a crossover cable needs a copper port, but S1:p1 is fiber/);
  assert.throws(() => loadSpec(noMedia), SpecError);
});

test("an auto cable needs both ports to use the same media", () => {
  const sp = fiberLan(); sp.links[0][3] = {};
  assert.equal(validateSpec(sp).ok, true);
  delete sp.nodes[1].media;
  assert.match(validateSpec(sp).errors[0].message, /no cable fits S1:p9 \(fiber\) to S2:p9 \(copper\)/);
});

test("a fiber link runs at 1 Gbit/s through the shaper; an explicit shape wins", () => {
  const net = Network.fromSpec(fiberLan());
  assert.equal(net.links[0].speed, 1e9);
  assert.equal(net.node("S1").ifaces.p9.shaper.rate, 1e9);
  assert.equal(net.node("S2").ifaces.p9.shaper.rate, 1e9, "both directions");
  assert.equal(net.node("A").ifaces.eth0.shaper, undefined, "copper stays unlimited");
  const slow = Network.fromSpec(fiberLan({shape: {rate: "10mbit", burst: 3000, limit: 8000}}));
  assert.equal(slow.node("S1").ifaces.p9.shaper.rate, 1e7);
  assert.equal(slow.node("S2").ifaces.p9.shaper.rate, 1e9, "shapeBack not given: the fiber default for that end");
  assert.equal(slow.links[0].speed, 1e7);
  assert.equal(runActions(fiberLan(), [{do: "ping", src: "A", dst: "10.0.0.2"}])[0].result.ok, true);
});

test("a loss model on a fiber end replaces the default shaper (one root qdisc per end)", () => {
  const net = Network.fromSpec(fiberLan({loss: {toBad: 0, toGood: 0, inBad: 0, inGood: 0}}));
  assert.equal(net.node("S1").ifaces.p9.shaper.constructor.name, "LossModel");
  assert.equal(net.node("S2").ifaces.p9.shaper.rate, 1e9);
});

test("media checks: unknown ports, unknown media, serial off routers", () => {
  const bad = {nodes: [host("A", "10.0.0.1/24", {media: {eth9: "fiber", eth0: "wire"}}), host("B", "10.0.0.2/24", {media: {eth0: "serial"}, clockRate: {eth0: 64000}})],
    links: [["A:eth0", "B:eth0"]]};
  const msgs = validateSpec(bad).errors.map(e => `${e.path} ${e.message}`).join("\n");
  assert.match(msgs, /\$\.nodes\[0\]\.media\.eth9 .*not one of its ports/);
  assert.match(msgs, /\$\.nodes\[0\]\.media\.eth0 .*media of eth0 is/);
  assert.match(msgs, /\$\.nodes\[1\]\.media\.eth0 .*serial ports exist on routers only/);
});

// ------------------------------------------------------------------ console cables

test("consoles are validated and exposed on the network; they carry no frames", () => {
  const spec = {nodes: [host("PC1", "10.0.0.1/24"), {name: "R1", kind: "router", ifaces: {eth0: "10.0.0.2/24"}}, {name: "SW1", kind: "switch"}], links: [["PC1:eth0", "R1:eth0", 1, {cable: "crossover"}]], consoles: [["PC1", "R1"], ["PC1", "SW1"]]};
  assert.equal(validateSpec(spec).ok, true);
  const net = Network.fromSpec(spec);
  assert.deepEqual(net.consoles, [{from: "PC1", to: "R1"}, {from: "PC1", to: "SW1"}]);
  const r = runActions(spec, [{do: "ping", src: "PC1", dst: "10.0.0.2"}])[0];
  assert.deepEqual(Object.keys(r.frames).sort(), ["PC1:eth0>R1:eth0", "R1:eth0>PC1:eth0"], "only the data cable carries frames");
});

test("console errors: from must be a PC, to a router or switch, one cable per console port", () => {
  const base = {nodes: [host("PC1", "10.0.0.1/24"), host("PC2", "10.0.0.3/24"), {name: "R1", kind: "router", ifaces: {eth0: "10.0.0.2/24"}}, {name: "SW1", kind: "switch"}], links: []};
  const msgs = c => validateSpec({...base, consoles: c}).errors.map(e => `${e.path} ${e.message}`).join("\n");
  assert.match(msgs([["R1", "SW1"]]), /\$\.consoles\[0\] a console cable starts at a PC \(host or server\), not at router "R1"/);
  assert.match(msgs([["PC1", "PC2"]]), /ends at a router or switch, not at host "PC2"/);
  assert.match(msgs([["PC1", "Nope"]]), /no node named "Nope"/);
  assert.match(msgs([["PC1", "R1"], ["PC2", "R1"]]), /R1 has one console port, and PC1 is already plugged into it/);
  assert.match(msgs("x"), /consoles is a list/);
  assert.match(msgs([["PC1"]]), /a console cable is \["PC1", "R1"\]/);
});

// ------------------------------------------------------------------ serial WAN

const wan = (r1 = {}, r2 = {}, link = {}) => ({
  nodes: [
    host("PC1", "10.1.0.10/24", {gw: "10.1.0.1"}),
    {name: "R1", kind: "router", ifaces: {eth0: "10.1.0.1/24", "s0/0": "10.0.0.1/30"}, media: {"s0/0": "serial"}, clockRate: {"s0/0": 64000}, ospf: {networks: ["10.0.0.0/8"], passive: ["eth0"]}, ...r1},
    {name: "R2", kind: "router", ifaces: {eth0: "10.2.0.1/24", "s0/0": "10.0.0.2/30"}, media: {"s0/0": "serial"}, ospf: {networks: ["10.0.0.0/8"], passive: ["eth0"]}, ...r2},
    host("SRV", "10.2.0.10/24", {gw: "10.2.0.1"}),
  ],
  links: [["PC1:eth0", "R1:eth0", 1, {cable: "crossover"}], ["R1:s0/0", "R2:s0/0", 1, {cable: "serial", dce: "R1:s0/0", ...link}], ["R2:eth0", "SRV:eth0", 1, {cable: "crossover"}]],
});
const wanRun = (spec, acts = [{do: "wait", seconds: 30}, {do: "ping", src: "PC1", dst: "10.2.0.10"}]) => runActions(spec, acts, {trace: true});

test("serial: the line comes up with a DCE clock rate; HDLC frames carry the IP packets, with no MAC and no ARP", () => {
  const spec = wan();
  assert.deepEqual(validateSpec(spec).errors, []);
  assert.deepEqual(validateSpec(spec).warnings, []);
  const net = Network.fromSpec(spec);
  const s = net.node("R1").ifaces["s0/0"];
  assert.equal(s.mac, null, "a serial interface has no MAC");
  assert.deepEqual([s.serial.encap, s.serial.clockRate, s.serial.dce], ["hdlc", 64000, true]);
  assert.equal(net.node("R2").ifaces["s0/0"].serial.dce, false);
  assert.equal(net.links[1].up, true); assert.equal(net.links[1].speed, 64000);
  assert.deepEqual(net.links[1].serial, {dce: "R1:s0/0", dte: "R2:s0/0", clockRate: 64000, encapsulation: {a: "hdlc", b: "hdlc"}});
  const [, p] = wanRun(spec);
  assert.equal(p.result.ok, true);
  assert.ok(p.trace.some(e => e.event === "hdlc" && /HDLC frame out s0\/0: IPv4 10\.1\.0\.10 → 10\.2\.0\.10 ttl 63 echo request/.test(e.detail)));
  assert.ok(!p.trace.some(e => e.event === "arp-request" && e.node.startsWith("R") && /10\.0\.0\./.test(e.detail)), "no ARP on the serial line");
  assert.equal(p.trace.filter(e => e.event === "hdlc" && /echo (request|reply)/.test(e.detail)).length, 2, "one echo each way over the line");
});

test("serial: frames on the cable are typed hdlc (or ppp) and wrap the IP packet", () => {
  for (const enc of ["hdlc", "ppp"]) {
    const spec = wan({encapsulation: enc === "ppp" ? {"s0/0": "ppp"} : undefined}, enc === "ppp" ? {encapsulation: {"s0/0": "ppp"}} : {});
    const net = Network.fromSpec(spec); const seen = [];
    net.taps.add((node, ifname, f) => { if (ifname === "s0/0") seen.push(f); });
    net.run(12);
    assert.ok(seen.length > 0);
    // PPP also asks whether the other end still answers (an LCP echo every 10 s, lcp-echo.js); HDLC sends none here
    const echoes = seen.filter(f => f.proto === "lcp"), data = seen.filter(f => f.proto !== "lcp");
    assert.equal(echoes.length > 0, enc === "ppp", enc);
    assert.ok(echoes.every(f => f.type === "ppp" && f.header.protocol === "0xc021" && /^Echo-(Request|Reply)$/.test(f.ppp.code) && !f.ip), JSON.stringify(echoes[0]));
    assert.ok(data.length > 0 && data.every(f => f.type === enc && f.proto === "ipv4" && f.ip.proto === "ospf" && f.header), `${enc}: ${JSON.stringify(data[0])}`);
    assert.equal(data[0].header.protocol, enc === "ppp" ? "0x0021" : "0x0800");
    assert.equal(data[0].header.address, enc === "ppp" ? "0xff" : "0x8f", "the OSPF hello goes to a multicast address");
  }
});

test("serial: the line speed is the clock rate, as serialization delay", () => {
  // wait 25 s: OSPF has converged and the line is idle between Hellos (at 20 s and 30 s)
  const rtt = rate => runActions(wan({clockRate: {"s0/0": rate}}), [{do: "wait", seconds: 25}, {do: "ping", src: "PC1", dst: "10.2.0.10"}])[1].result.rtt_ms;
  const bytes = frameBytes({type: "hdlc", proto: "ipv4", ip: {proto: "icmp", icmp: {type: 8}}});   // an echo packet: 20 + 8 + 16 bytes of IP, 6 of framing
  assert.equal(bytes, 50);
  assert.equal(frameBytes({type: "ppp", proto: "ipv4", ip: {proto: "icmp", icmp: {type: 0}}}), 50);
  const slow = rtt(64000), fast = rtt(1544000);
  // the request and the reply each wait bytes * 8 / rate on the line
  const want = 2 * bytes * 8 * (1 / 64000 - 1 / 1544000) * 1000;
  assert.ok(Math.abs((slow - fast) - want) < 0.05, `64 kbit/s ${slow} ms vs 1.544 Mbit/s ${fast} ms, expected a difference of ${want.toFixed(3)} ms`);
});

test("serial: frames queue in front of a slow line and a full queue drops them", () => {
  const [a] = runActions(wan({clockRate: {"s0/0": 9600}}), [{do: "wait", seconds: 30}, {do: "udpBurst", src: "PC1", dst: "10.2.0.10", port: 9, count: 100, size: 1000}], {trace: false}).slice(1);
  assert.ok(a.drops["R1:s0/0"] > 0, "more than the 50000-byte queue was sent");
});

test("serial: no clock rate on the DCE end keeps the line protocol down, with a reason", () => {
  const spec = wan({clockRate: undefined});
  const v = validateSpec(spec); assert.equal(v.ok, true);
  assert.match(v.warnings[0].message, /line protocol down: no clock rate on the DCE end R1:s0\/0 \(the link loads and stays down\)/);
  const net = Network.fromSpec(spec);
  assert.equal(net.links[1].up, false); assert.match(net.links[1].reason, /no clock rate on the DCE end R1:s0\/0/);
  assert.equal(net.node("R1").ifaces["s0/0"].serial.line, "down");
  const [, p] = wanRun(spec);
  assert.equal(p.result.ok, false);
  assert.equal(p.frames["R1:s0/0>R2:s0/0"], undefined);
});

test("serial: the DTE end needs no clock rate (one set there is only a warning)", () => {
  const spec = wan({}, {clockRate: {"s0/0": 9600}});
  assert.equal(wanRun(spec)[1].result.ok, true);
});

test("serial: both ends must use the same encapsulation", () => {
  const spec = wan({}, {encapsulation: {"s0/0": "ppp"}});
  const net = Network.fromSpec(spec);
  assert.equal(net.links[1].up, false);
  assert.match(net.links[1].reason, /line protocol down: encapsulation mismatch \(R1:s0\/0 hdlc, R2:s0\/0 ppp\)/);
  assert.equal(wanRun(spec)[1].result.ok, false);
  const both = wan({encapsulation: {"s0/0": "ppp"}}, {encapsulation: {"s0/0": "ppp"}});
  assert.equal(wanRun(both)[1].result.ok, true);
});

test("serial: a cable with no dce names no clock source: down, with a warning", () => {
  const spec = wan(); delete spec.links[1][3].dce;
  const v = validateSpec(spec);
  assert.ok(v.warnings.some(w => /has no "dce"/.test(w.message)));
  assert.match(Network.fromSpec(spec).links[1].reason, /no DCE end chosen/);
});

test("serial: static routes work over the line (no routing protocol)", () => {
  const spec = wan({ospf: undefined, routes: [["10.2.0.0/24", "10.0.0.2"]]}, {ospf: undefined, routes: [["10.1.0.0/24", "10.0.0.1"]]});
  assert.equal(validateSpec(spec).ok, true);
  assert.equal(runActions(spec, [{do: "ping", src: "PC1", dst: "10.2.0.10"}])[0].result.ok, true);
});

test("serial: traceroute crosses the line and names both routers", () => {
  const [, t] = wanRun(wan(), [{do: "wait", seconds: 30}, {do: "traceroute", src: "PC1", dst: "10.2.0.10"}]);
  assert.equal(t.result.reached, true);
  assert.deepEqual(t.result.hops.map(h => h.from), ["10.1.0.1", "10.0.0.2", "10.2.0.10"]);
});

test("serial: OSPF runs point-to-point (no DR election), hello 10 s, dead 40 s, like OSPF point-to-point on Ethernet", () => {
  const net = Network.fromSpec(wan());
  net.run(30);
  const o = net.node("R1").ospf;
  const i = o.interfaces().find(x => x.iface === "s0/0");
  assert.equal(i.type, "point-to-point"); assert.equal(i.state, "Point-To-Point"); assert.equal(i.dr, "0.0.0.0");
  assert.deepEqual(o.neighbors().map(n => [n.state, n.role]), [["Full", "-"]]);
  assert.equal(o.ifs.get("s0/0").hello, 10); assert.equal(o.ifs.get("s0/0").dead, 40);
  assert.ok(o.fib().some(r => r.cidr === "10.2.0.0/24" && r.iface === "s0/0"));
});

test("serial: the OSPF dead timer works over the line: a cut kills the adjacency", () => {
  const net = Network.fromSpec(wan());
  net.run(30); net.setLink("R1:s0/0", false); net.run(32);
  assert.equal(net.node("R2").ospf.neighbors().length, 0);
  assert.equal(net.node("R2").ospf.fib().some(r => r.cidr === "10.1.0.0/24"), false);
});

test("serial: RIP runs over the line", () => {
  const rip = {networks: ["10.0.0.0/8"], passive: ["eth0"]};
  const [, p] = wanRun(wan({ospf: undefined, rip}, {ospf: undefined, rip}), [{do: "wait", seconds: 70}, {do: "ping", src: "PC1", dst: "10.2.0.10"}]);
  assert.equal(p.result.ok, true);
});

test("serial errors: serial only on router ports, serial cable needs serial ports, dce must be an end, IPv6 is not modeled", () => {
  const errs = spec => validateSpec(spec).errors.map(e => `${e.path} ${e.message}`).join("\n");
  const noMedia = wan(); delete noMedia.nodes[2].media;
  assert.match(errs(noMedia), /a serial cable needs a serial port, but R2:s0\/0 is copper/);
  const badDce = wan(); badDce.links[1][3].dce = "PC1:eth0";
  assert.match(errs(badDce), /dce "PC1:eth0" is not one end of this cable/);
  const dceOnCopper = wan(); dceOnCopper.links[0][3].dce = "PC1:eth0";
  assert.match(errs(dceOnCopper), /dce only applies to a serial cable/);
  const v6 = wan(); v6.nodes[1].ifaces6 = {"s0/0": "2001:db8::1/64"};
  assert.match(errs(v6), /IPv6 over a serial line is not modeled yet/);
  const ethClock = wan(); ethClock.nodes[1].clockRate = {eth0: 64000};
  assert.match(errs(ethClock), /\$\.nodes\[1\]\.clockRate\.eth0 .*clockRate is for serial ports/);
  const badRate = wan(); badRate.nodes[1].clockRate = {"s0/0": 5};
  assert.match(errs(badRate), /clockRate of s0\/0 is a whole number of bits per second/);
  const badEnc = wan(); badEnc.nodes[1].encapsulation = {"s0/0": "frame-relay"};
  assert.match(errs(badEnc), /encapsulation of s0\/0 is "hdlc" or "ppp"/);
  const bcast = wan(); bcast.nodes[1].ospf.interfaces = {"s0/0": {type: "broadcast"}};
  assert.match(errs(bcast), /OSPF cannot run it as a broadcast network/);
  const notRouter = wan(); notRouter.nodes[0].media = {eth0: "serial"};
  assert.match(errs(notRouter), /\$\.nodes\[0\]\.media\.eth0 .*serial ports exist on routers only/);
  const nonsense = wan(); nonsense.links[1][3].cable = "string-and-cups";
  assert.match(errs(nonsense), /cable must be one of "auto", "straight"/);
  assert.match(errs({nodes: [host("A", "10.0.0.1/24", {autoMdix: "yes"})], links: []}), /autoMdix is true or false/);
});

test("analyzeCable on its own", () => {
  const a = {ref: "A:e0", node: {kind: "host"}}, b = {ref: "S:p1", node: {kind: "switch"}};
  assert.equal(analyzeCable(a, b, {cable: "straight"}).reason, null);
  assert.match(analyzeCable(a, b, {cable: "crossover"}).reason, /needs straight-through/);
  assert.equal(analyzeCable(a, b, {}).media, "copper");
});
