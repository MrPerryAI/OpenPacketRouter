import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {Network, Clock, LogBus, ping, applySpec, validateSpec, levelNumber, loggingOf} from "../src/index.js";

const load = n => JSON.parse(fs.readFileSync(new URL(`../../validate/ospf/${n}.net`, import.meta.url)));
const clone = o => JSON.parse(JSON.stringify(o));
// a pretend wall clock and timer so the realtime path is deterministic
function fake() {
  const f = {t: 0, timers: [], now: () => f.t, setTimer: (fn, ms) => { f.timers.push({fn, at: f.t + ms}); return f.timers.length; }, clearTimer: () => {}};
  f.wall = ms => { const end = f.t + ms; for (;;) { const due = f.timers.filter(x => !x.done && x.at <= end).sort((a, b) => a.at - b.at)[0]; if (!due) break; due.done = true; f.t = due.at; due.fn(); } f.t = end; };
  return f;
}

test("Clock: network time follows the wall clock at the chosen scale, stops when paused, and advance() is deterministic", () => {
  const net = Network.fromSpec(load("ospf-p2p")), w = fake();
  const clock = new Clock(net, {scale: 10, now: w.now, setTimer: w.setTimer, clearTimer: w.clearTimer});
  clock.start(); w.wall(1000);
  assert.ok(Math.abs(net.time - 10) < 0.5, `1 s of wall time at 10x is about 10 s, got ${net.time}`);
  clock.pause(); const frozen = net.time; w.wall(5000);
  assert.equal(net.time, frozen, "paused: nothing happens");
  clock.advance(30);
  assert.ok(Math.abs(net.time - (frozen + 30)) < 1e-9);
  assert.ok(net.node("R1").ospf.neighbors().length > 0, "protocols ran while the clock moved");
});

test("Network.stepEvent processes one event at a time and reports when nothing is pending", () => {
  const net = Network.fromSpec(load("ospf-p2p"));
  const t = net.stepEvent(); assert.equal(typeof t, "number");
  const before = net.events; net.stepEvent(); assert.equal(net.events, before + 1);
  assert.ok(net.nextEventTime() >= net.time);
});

test("the engine's validated run path is unchanged without a bus: no logbus, same trace", () => {
  const a = Network.fromSpec(load("ospf-p2p")), b = Network.fromSpec(load("ospf-p2p"));
  new LogBus().attach(b);
  a.run(30); b.run(30);
  assert.equal(JSON.stringify(a.trace), JSON.stringify(b.trace), "a bus only listens: the trace is byte-identical");
  assert.deepEqual([...a.counters], [...b.counters]);
});

test("log messages: link down and up, line protocol, OSPF adjacency changes, with severities", () => {
  const net = Network.fromSpec(load("ospf-p2p")), bus = new LogBus().attach(net), seen = [];
  const R1 = net.spec.nodes.find(n => n.kind === "router").name;
  bus.listen(R1, m => seen.push(m));
  net.run(25);
  assert.ok(seen.some(m => m.facility === "OSPF" && m.mnemonic === "ADJCHG" && /to Full/.test(m.text) && m.severity === 5), "adjacency reached Full");
  seen.length = 0;
  const link = net.links.find(l => l.a.node.name === R1 || l.b.node.name === R1);
  const ref = `${link.a.node.name}:${link.a.name}`;
  net.setLink(ref, false);
  const down = seen.filter(m => m.facility === "LINK" || m.facility === "LINEPROTO");
  assert.ok(down.some(m => m.facility === "LINK" && m.severity === 3 && /down/.test(m.text)));
  assert.ok(down.some(m => m.facility === "LINEPROTO" && m.severity === 5 && /down/.test(m.text)));
  assert.match(bus.format(down[0]), /^\d\d:\d\d:\d\d\.\d{3}: %LINK-3-UPDOWN: /);
  net.run(net.time + 60);
  assert.ok(seen.some(m => m.mnemonic === "ADJCHG" && /Down/.test(m.text)), "the OSPF neighbour went down");
  seen.length = 0; net.setLink(ref, true);
  assert.ok(seen.some(m => m.facility === "LINK" && /now up/.test(m.text)));
});

test("settings: console level filters the console, buffered keeps what show logging reads, hosts get the same message over the network", () => {
  const spec = load("ospf-p2p"), R1 = spec.nodes.find(n => n.kind === "router").name;
  spec.nodes.find(n => n.name === R1).management = {logging: {console: 3, buffered: {size: 4096, level: 6}, timestamps: "none"}};
  assert.deepEqual(validateSpec(spec).errors, []);
  const net = Network.fromSpec(spec), bus = new LogBus().attach(net), shown = [];
  bus.listen(R1, m => { if (m.toConsole) shown.push(m); });
  net.run(1);
  const link = net.links.find(l => l.a.node.name === R1 || l.b.node.name === R1);
  net.setLink(`${link.a.node.name}:${link.a.name}`, false);
  assert.ok(shown.length && shown.every(m => m.severity <= 3), "only errors and worse reach the console");
  assert.ok(bus.history(R1).some(m => m.severity === 5), "the buffer (informational) kept the notice that the console skipped");
  assert.doesNotMatch(bus.format(shown[0]), /^\d\d:/, "timestamps none");
  assert.deepEqual(loggingOf(undefined).console, 7);
  assert.equal(levelNumber("warn"), 4); assert.equal(levelNumber("inform"), 6); assert.equal(levelNumber("9"), null);
});

test("logging host sends the same message as a UDP 514 syslog datagram on the live network", () => {
  const spec = clone(load("ospf-p2p"));
  const R1 = spec.nodes.find(n => n.kind === "router").name;
  const server = spec.nodes.find(n => n.kind === "host" || n.kind === "server");
  const addr = Object.values(server.ifaces)[0].split("/")[0];
  server.services = {...(server.services || {}), syslog: true};
  spec.nodes.find(n => n.name === R1).management = {logging: {hosts: [addr], trap: 7}};
  const net = Network.fromSpec(spec); new LogBus().attach(net);
  net.run(30);
  const link = net.links.find(l => l.a.node.name === R1 || l.b.node.name === R1);
  assert.ok(link);
  const before = (net.node(server.name).syslogLog || []).length;
  // the router sends from its own address: it needs a route to the server, which OSPF has by now when the server is on a routed LAN
  net.logbus.emit(R1, {facility: "SYS", severity: 5, mnemonic: "TEST", text: "hello"});
  net.run(net.time + 2);
  const got = (net.node(server.name).syslogLog || []).slice(before);
  assert.ok(net.node(R1).route(addr), "the router has a route to the syslog host");
  assert.ok(got.some(x => /%SYS-5-TEST: hello/.test(x)), JSON.stringify(got));
});

test("debug flags turn the engine's trace of one subsystem into console output, and undebug turns it off", () => {
  const net = Network.fromSpec(load("ospf-p2p")), bus = new LogBus().attach(net), out = [];
  const R1 = net.spec.nodes.find(n => n.kind === "router").name;
  bus.listen(R1, m => { if (m.debug) out.push(m.text); });
  bus.setDebug(R1, "ip-ospf-adj", true);
  net.run(25);
  assert.ok(out.length && out.every(t => /^OSPF-ADJ: /.test(t)), "adjacency debug only");
  assert.ok(out.some(t => /→ Full/.test(t)));
  const n = out.length; bus.clearDebug(R1); net.run(net.time + 30);
  assert.equal(out.length, n, "nothing after undebug");
  assert.deepEqual(bus.debugFlags(R1), []);
});

test("debug ip icmp and debug ip packet show the pings a router handles", () => {
  const net = Network.fromSpec(load("ospf-p2p")), bus = new LogBus().attach(net), icmp = [], ip = [];
  net.run(25);
  const R1 = net.spec.nodes.find(n => n.kind === "router").name;
  bus.listen(R1, m => { if (m.debug) (m.mnemonic === "ip-icmp" ? icmp : ip).push(m.text); });
  bus.setDebug(R1, "ip-icmp", true); bus.setDebug(R1, "ip-packet", true);
  const dst = Object.values(net.spec.nodes.find(n => n.kind === "host").ifaces)[0].split("/")[0];
  const src = net.spec.nodes.find(n => n.kind === "host" && !Object.values(n.ifaces).some(a => a.startsWith(dst))).name;
  assert.equal(ping(net, src, dst).ok, true);
  assert.ok(ip.some(t => /forwarded/.test(t)), "the router forwarded the echo");
});

test("applySpec on a running network: a static route takes effect in place, ARP/MAC state and the clock survive, no rebuild", () => {
  const spec = load("ospf-p2p"), net = Network.fromSpec(spec);
  net.run(25);
  const host = spec.nodes.find(n => n.kind === "host"), dst = Object.values(spec.nodes.filter(n => n.kind === "host")[1].ifaces)[0].split("/")[0];
  assert.equal(ping(net, host.name, dst).ok, true);
  const arp = net.node(host.name).arp.size, t = net.time, same = net.node(host.name);
  const next = clone(spec); const r = next.nodes.find(n => n.kind === "router");
  r.routes = [...(r.routes || []), ["192.0.2.0/24", Object.values(r.ifaces)[0].split("/")[0].replace(/\.\d+$/, ".99")]];   // a static route that was not there
  const res = applySpec(net, next);
  assert.equal(res.ok, true); assert.deepEqual(res.swapped, []); assert.deepEqual(res.patched, [r.name]);
  assert.ok(net.node(r.name).routes.some(x => x.cidr === "192.0.2.0/24"));
  assert.equal(net.time, t, "the clock did not restart"); assert.equal(net.node(host.name), same, "an unchanged device is the same object");
  assert.equal(net.node(host.name).arp.size, arp, "ARP cache not flushed");
});

test("applySpec: shutdown, banner and logging changes are applied in place: nothing restarts, the neighbour sees the carrier change", () => {
  const spec = load("ospf-p2p"), net = Network.fromSpec(spec), bus = new LogBus().attach(net);
  net.run(25);
  const r = spec.nodes.find(n => n.kind === "router"), device = net.node(r.name), eth = Object.keys(r.ifaces)[0];
  const next = clone(spec), nr = next.nodes.find(n => n.name === r.name);
  nr.shutdown = [eth]; nr.management = {banner: "hello", logging: {console: 3}};
  const res = applySpec(net, next);
  assert.deepEqual(res.swapped, []); assert.deepEqual(res.patched, [r.name]);
  assert.equal(net.node(r.name), device, "the same device object keeps running");
  assert.equal(device.ifaces[eth].link.up, false); assert.equal(device.management.banner, "hello");
  assert.equal(bus.settings(r.name).console, 3, "the logging change is in effect at once");
  const nbr = device.ospf.neighbors().filter(n => n.iface === eth);
  assert.equal(nbr.length, 0, "the neighbour on the shut interface is gone; the others stay");
  assert.ok(device.ospf.neighbors().length > 0 || Object.keys(r.ifaces).length === 1);
  const back = clone(next); back.nodes.find(n => n.name === r.name).shutdown = [];
  assert.deepEqual(applySpec(net, back).patched, [r.name]);
  net.run(net.time + 30);
  assert.equal(device.ifaces[eth].link.up, true); assert.ok(device.ospf.neighbors().some(n => n.iface === eth && n.state === "Full"), "the adjacency forms again");
});

const example = n => JSON.parse(fs.readFileSync(new URL(`../../examples/${n}/spec.json`, import.meta.url)));
const collect = (net, bus, device) => { const out = []; bus.listen(device, m => out.push(m)); return out; };

test("messages: port-security violation (restrict and shutdown), err-disable and recovery", () => {
  for (const [violation, sev, mnemonic] of [["restrict", 5, "PSECURE_VIOLATION"], ["shutdown", 2, "PSECURE_VIOLATION"]]) {
    const spec = example("port-security"); spec.nodes.find(n => n.name === "SW1").portSecurity.p1.violation = violation;
    const net = Network.fromSpec(spec), bus = new LogBus().attach(net), got = collect(net, bus, "SW1");
    ping(net, "A", "10.0.0.3"); ping(net, "B", "10.0.0.3");
    const v = got.find(m => m.facility === "PORT_SECURITY");
    assert.ok(v && v.severity === sev && v.mnemonic === mnemonic, `${violation}: ${JSON.stringify(got.map(m => m.line))}`);
    if (violation === "shutdown") {
      assert.ok(got.some(m => m.facility === "PM" && m.mnemonic === "ERR_DISABLE" && m.severity === 4), "err-disable is reported");
      assert.ok(got.some(m => m.facility === "LINK" && /err-disabled/.test(m.text)), "the port's link goes down with the cause named");
      net.node("SW1").errdisableRecover("p1", "psecure-violation");
      assert.ok(got.some(m => m.mnemonic === "ERR_RECOVER"), "recovery is reported");
    }
  }
});

test("messages: RIP neighbours are heard and time out", () => {
  const net = Network.fromSpec(example("rip-chain")), bus = new LogBus().attach(net), got = collect(net, bus, "R2");
  net.run(60);
  assert.ok(got.filter(m => m.facility === "RIP" && m.mnemonic === "NEIGHBOR" && /up/.test(m.text)).length >= 2, JSON.stringify(got.map(m => m.line)));
  const link = net.links.find(l => [l.a.node.name, l.b.node.name].includes("R1") && [l.a.node.name, l.b.node.name].includes("R2"));
  net.setLink(`${link.a.node.name}:${link.a.name}`, false);
  net.run(net.time + 400);
  assert.ok(got.some(m => m.facility === "RIP" && /down/.test(m.text)), "the neighbour behind the cut cable timed out");
});

test("messages: spanning tree port states and topology changes", () => {
  const net = Network.fromSpec(example("loop-with-stp")), bus = new LogBus().attach(net);
  const sw = net.spec.nodes.filter(n => n.kind === "switch").map(n => n.name), seen = sw.flatMap(n => collect(net, bus, n));
  net.run(60);
  const all = sw.flatMap(n => bus.history(n));
  assert.ok(all.some(m => m.facility === "SPANTREE" && m.mnemonic === "PORTSTATE" && /to forwarding/.test(m.text)), "ports reach forwarding");
  assert.ok(all.some(m => m.facility === "SPANTREE" && m.mnemonic === "TOPOTRAP"), "a topology change is seen");
  void seen;
});

test("messages: a router's DHCP server that cannot honour a request says so", () => {
  const spec = {version: 1, nodes: [
    {name: "R", kind: "router", ifaces: {eth0: "10.0.0.1/24"}, services: {dhcp: {range: ["10.0.0.100", "10.0.0.100"], lease: 3600, router: "10.0.0.1"}}},
    {name: "SW", kind: "switch"}, {name: "A", kind: "host", ifaces: {eth0: "dhcp"}}, {name: "B", kind: "host", ifaces: {eth0: "dhcp"}}],
    links: [["R:eth0", "SW:p1"], ["A:eth0", "SW:p2"], ["B:eth0", "SW:p3"]]};
  assert.deepEqual(validateSpec(spec).errors, []);
  const net = Network.fromSpec(spec), bus = new LogBus().attach(net);
  net.run(40);
  const got = bus.history("R");
  assert.ok(got.some(m => m.facility === "DHCPD" && m.severity === 4 && /no address available/.test(m.text)), JSON.stringify(got.map(m => m.line)));
});

test("independent router edits keep established OSPF neighbors, ARP and timers", () => {
  const net = Network.fromSpec(load("ospf-p2p"));
  net.run(25);
  assert.ok(ping(net, "H1", "10.3.0.10").ok);
  const r = net.node("R1"), ospf = r.ospf, arp = clone([...r.arp]), time = net.time;
  const neighbors = ospf.neighbors();
  assert.equal(neighbors.length, 2);
  assert.ok(neighbors.every(n => n.state === "Full") && arp.length);
  function change(settings) {
    const spec = clone(net.spec);
    Object.assign(spec.nodes.find(n => n.name === "R1"), settings);
    assert.deepEqual(applySpec(net, spec).swapped, []);
    assert.equal(net.node("R1"), r);
    assert.equal(r.ospf, ospf);
    assert.deepEqual(ospf.neighbors(), neighbors);
    assert.deepEqual([...r.arp], arp);
    assert.equal(net.time, time);
    assert.equal(r.bootTime, 0);
  }
  change({routes: [["192.0.2.0/24", "10.12.0.2"]]});
  assert.ok(r.routes.some(x => x.cidr === "192.0.2.0/24"));
  change({descriptions: {eth0:"uplink"}});
  assert.equal(net.spec.nodes[0].descriptions.eth0, "uplink");
  change({acl: {lists: {LAN: [{action:"permit"}]}}});
  assert.equal(r.acl.lists.LAN[0].permit, true);
  change({nameServer:"10.12.0.2"});
  assert.equal(r.nameServer, "10.12.0.2");
  change({routes: []});
  assert.equal(r.routes.length, 0);
  change({rip: {networks:["10.0.0.0/8"]}});
  const rip = r.rip;
  change({rip: null});
  assert.equal(r.rip, null);
  assert.ok(rip.retired);
  net.run(time + 10);
  assert.deepEqual(ospf.neighbors(), neighbors);
});

test("VLAN creation, naming and unused port edits preserve forwarding, discovery and learned addresses", () => {
  const net = Network.fromSpec({version:1, nodes:[
    ...["S", "T"].map(name => ({name, kind:"switch", model:"S8", vlanDb:{}, stp:{mode:"pvst"}})),
    {name:"A", kind:"host", ifaces:{e:"10.0.0.1/24"}}, {name:"B", kind:"host", ifaces:{e:"10.0.0.2/24"}}
  ], links:[["S:FastEthernet0/1","T:FastEthernet0/1"], ["A:e","S:FastEthernet0/2"], ["B:e","T:FastEthernet0/2"]]});
  net.run(70);
  assert.ok(ping(net,"A","10.0.0.2").ok);
  const s = net.node("S"), tree = s.stp.inst.get(1), neighbors = s.cdp.neighbors(), mac = [...s.table], time = net.time;
  assert.ok(mac.length && neighbors.length);
  for (const settings of [{vlanDb:{99:{}}}, {vlanDb:{99:{name:"Office"}}},
    {stp:{mode:"pvst", edge:{"FastEthernet0/4":true}}}, {vlans:{"FastEthernet0/5":{access:99}}}]) {
    const spec = clone(net.spec);
    Object.assign(spec.nodes[0], settings);
    assert.deepEqual(applySpec(net, spec).swapped, []);
    assert.equal(net.node("S"), s);
    assert.equal(s.stp.inst.get(1), tree);
    assert.equal(s.stp.stateOf("FastEthernet0/1",1), "forwarding");
    assert.deepEqual(s.cdp.neighbors(), neighbors);
    assert.deepEqual([...s.table], mac);
    assert.equal(net.time, time);
    assert.equal(s.bootTime, 0);
    assert.ok(s.vlanActive(99));
  }
  assert.equal(s.vlanDb.name(99), "Office");
  assert.equal(s.stp.edgeOf["FastEthernet0/4"], true);
  assert.equal(s.vcfg("FastEthernet0/5").pvid, 99);
  assert.ok(ping(net,"A","10.0.0.2").ok);
});

test("legacy VLAN labels leave the running tree and learned addresses alone", () => {
  const net = Network.fromSpec({version:1, nodes:[{kind:"switch", name:"S", stp:{}},
    {kind:"host", name:"A", ifaces:{e:"10.0.0.1/24"}}, {kind:"host", name:"B", ifaces:{e:"10.0.0.2/24"}}],
    links:[["S:p","A:e"], ["S:q","B:e"]]});
  net.run(40);
  assert.ok(ping(net, "A", "10.0.0.2").ok);
  const tree = net.node("S").stp, mac = [...net.node("S").table];
  assert.ok(mac.length);
  for (const labels of [{vlanIds:[99]}, {vlanNames:{99:"Office"}}]) {
    const next = clone(net.spec);
    delete next.nodes[0].vlanIds;
    Object.assign(next.nodes[0], labels);
    assert.deepEqual(applySpec(net, next).swapped, []);
    assert.equal(net.node("S").stp, tree);
    assert.deepEqual([...net.node("S").table], mac);
    assert.equal(net.spec.nodes[0].vlanNames?.[99], labels.vlanNames?.[99]);
  }
});

// An edit must also take effect on the neighbors, not only leave the device running.
test("editing BGP closes the old session, so the neighbor is Established again within a minute", () => {
  const router = (name, asn, ip, peer, remoteAs, lan) => ({name, kind:"router", ifaces:{e:ip + "/24", lan:lan + ".1/24"},
    bgp:{asn, neighbors:[{ip:peer, remoteAs}], networks:[lan + ".0/24"]}});
  const net = Network.fromSpec({version:1, nodes:[router("R1",65001,"10.0.0.1","10.0.0.2",65002,"10.1.0"), router("R2",65002,"10.0.0.2","10.0.0.1",65001,"10.2.0")],
    links:[["R1:e","R2:e"]]});
  const state = n => [...net.node(n).bgp.peers.values()][0].state;
  net.run(90);
  assert.equal(state("R1"), "Established");
  const next = clone(net.spec);
  next.nodes[0].bgp.networks = [];
  assert.equal(applySpec(net, next).ok, true);
  net.run(net.time + 60);
  assert.deepEqual([state("R1"), state("R2")], ["Established", "Established"]);
  assert.ok(!net.node("R2").bgp.fib().some(r => r.cidr === "10.1.0.0/24"), "the withdrawn network is gone");
});

test("an edited DHCP pool serves the next client and keeps the leases already given", () => {
  const net = Network.fromSpec({version:1, nodes:[
    {name:"R", kind:"router", ifaces:{lan:"10.5.0.1/24"}, services:{dhcp:{range:["10.5.0.100","10.5.0.120"], router:"10.5.0.1"}}}, {name:"SW", kind:"switch"},
    {name:"A", kind:"host", ifaces:{e:"dhcp"}}, {name:"B", kind:"host", ifaces:{e:"dhcp"}}], links:[["R:lan","SW:p1"],["A:e","SW:p2"],["B:e","SW:p3"]]});
  net.setLink("B:e", false);
  net.run(30);
  assert.equal(net.node("A").ifaces.e.ip, "10.5.0.100");
  const next = clone(net.spec);
  Object.assign(next.nodes[0].services.dhcp, {range:["10.5.0.200","10.5.0.210"], dns:"10.5.0.53"});
  assert.equal(applySpec(net, next).ok, true);
  net.setLink("B:e", true);
  net.run(net.time + 90);
  assert.equal(net.node("B").ifaces.e.ip, "10.5.0.200");
  assert.equal(net.node("B").ifaces.e.dhcpLease.dns, "10.5.0.53");
  assert.equal(net.node("A").ifaces.e.ip, "10.5.0.100");
  assert.equal(net.node("R").dhcpLeases.size, 2);
});

test("OSPF advertises an added static or default route and withdraws a removed one", () => {
  const router = (name, ip, ospf) => ({name, kind:"router", ifaces:{e:ip + "/24", ...(name === "R1" ? {out:"203.0.113.1/24"} : {})}, ospf:{interfaces:{e:{}}, networks:["10.0.0.0/24"], ...ospf}});
  const spec = {version:1, nodes:[router("R1","10.0.0.1",{redistribute:[{source:"static"}], defaultOriginate:true}), router("R2","10.0.0.2",{}), {name:"H", kind:"host", ifaces:{e:"203.0.113.2/24"}}],
    links:[["R1:e","R2:e"],["R1:out","H:e"]]};
  const net = Network.fromSpec(spec);
  const learned = () => net.node("R2").ospf.fib().map(r => r.cidr).filter(c => ["192.168.50.0/24","0.0.0.0/0"].includes(c)).sort();
  net.run(90);
  assert.deepEqual(learned(), []);
  const next = clone(net.spec);
  Object.assign(next.nodes[0], {routes:[["192.168.50.0/24","203.0.113.2"]], gw:"203.0.113.2"});
  assert.equal(applySpec(net, next).ok, true);
  net.run(net.time + 60);
  assert.deepEqual(learned(), ["0.0.0.0/0","192.168.50.0/24"]);
  const back = clone(next);
  delete back.nodes[0].routes; delete back.nodes[0].gw;
  assert.equal(applySpec(net, back).ok, true);
  net.run(net.time + 60);
  assert.deepEqual(learned(), []);
});

test("Clock: an exception in the simulation stops the run and is reported, never left looking like it runs", () => {
  const net = Network.fromSpec(load("ospf-p2p")), w = fake(), seen = [];
  const clock = new Clock(net, {now: w.now, setTimer: w.setTimer, clearTimer: w.clearTimer, onError: e => seen.push(e.message)});
  clock.start();
  net.stepEvent = () => { throw new Error("boom"); };
  w.wall(1000);
  assert.deepEqual(seen, ["boom"]);
  assert.equal(clock.running, false);
  clock.pause(); clock.setScale(4);
});

test("a sliced clock yields between batches and spends the rest of its tick in event order", () => {
  const w = fake(), events = [0.02, 0.04, 0.06], fired = [];
  const net = {time: 0, _start() {}, nextEventTime: () => events[0] ?? null,
    stepEvent() { this.time = events.shift(); fired.push(this.time); }};
  const batches = [];
  const clock = new Clock(net, {now: w.now, setTimer: w.setTimer, clearTimer: w.clearTimer,
    resumeLag: true, maxEvents: 0, onTick: () => batches.push(fired.length)});
  clock.start();
  w.wall(100);
  assert.deepEqual(fired, [0.02, 0.04, 0.06]);
  assert.deepEqual(batches, [1, 2, 3, 3]);
  assert.equal(net.time, 0.1);
});

test("time a sliced clock still owes is not run at a newly chosen speed", () => {
  const w = fake(); let heavy = true;
  const net = {time: 0, _start() {}, nextEventTime() { return heavy ? this.time + 0.001 : null; }, stepEvent() { this.time += 0.001; }};
  const clock = new Clock(net, {now: w.now, setTimer: () => 1, clearTimer: () => {}, resumeLag: true, maxEvents: 0});
  clock.start();
  w.wall(1000); clock.tick();
  assert.equal(clock.lagging, true);
  heavy = false;
  const before = net.time;
  heavy = true; clock.setScale(16); heavy = false;
  w.wall(100); clock.tick();
  assert.ok(net.time - before < 1.7, `advanced ${net.time - before} s in 0.1 s at 16 times`);
});
