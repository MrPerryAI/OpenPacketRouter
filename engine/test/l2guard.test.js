import test from "node:test";
import assert from "node:assert/strict";
import {Network, ping, runActions, validateSpec} from "../src/index.js";

// DHCP snooping bindings, dynamic ARP inspection and IP source guard (teaching model, engine/src/l2guard.js)
const spec = (snoop = {}, lease = 40) => ({version: 1, nodes: [
  {name: "SW", kind: "switch", dhcpSnooping: {trusted: ["p1"], ...snoop}},
  {name: "SRV", kind: "server", ifaces: {eth0: "10.0.0.1/24"}, services: {dhcp: {range: ["10.0.0.100", "10.0.0.110"], lease, router: "10.0.0.1"}}},
  {name: "PC1", kind: "host", ifaces: {eth0: "dhcp"}}, {name: "PC2", kind: "host", ifaces: {eth0: "dhcp"}},
  {name: "ATT", kind: "host", ifaces: {eth0: "10.0.0.77/24"}}],
  links: [["SRV:eth0", "SW:p1"], ["PC1:eth0", "SW:p2"], ["ATT:eth0", "SW:p3"], ["PC2:eth0", "SW:p4"]]});
const get = (net, c = "SW") => net.node(c).l2guardState();
function boot(snoop, l) {
  const net = Network.fromSpec(spec(snoop, l)); net.run(3);          // clients start by themselves
  return net;
}

test("binding lifecycle: an ACK through the switch binds MAC, IP, lease, VLAN and port; release removes it; expiry removes it", () => {
  const net = boot({}, 40);
  let b = get(net).bindings; assert.equal(b.length, 2);
  const pc1 = b.find(x => x.port === "p2");
  assert.deepEqual({ip: pc1.ip, vlan: pc1.vlan, lease: pc1.lease, type: pc1.type, mac: pc1.mac}, {ip: pc1.ip, vlan: 1, lease: 40, type: "dhcp-snooping", mac: net.node("PC1").ifaces.eth0.mac});
  assert.match(pc1.ip, /^10\.0\.0\.1\d\d$/); assert.ok(pc1.remaining <= 40 && pc1.remaining > 30);
  // a client that renews gets a fresh binding (same entry, longer life)
  net.run(net.time + 25); b = get(net).bindings.find(x => x.port === "p2"); assert.ok(b.remaining > 25, "renewed at half the lease");
  // the cable to PC2 goes away: its lease runs out and the binding goes with it
  net.setLink("PC2:eth0", false); net.run(net.time + 41);
  assert.equal(get(net).bindings.some(x => x.port === "p4"), false, "expired");
  assert.equal(get(net).bindings.some(x => x.port === "p2"), true, "PC1 kept renewing");
  // a RELEASE from the right port removes it at once
  const rel = {src: net.node("PC1").ifaces.eth0.mac, dst: "ff:ff:ff:ff:ff:ff", type: "ipv4", ip: {src: "10.0.0.1", dst: "10.0.0.1", ttl: 64, proto: "udp", udp: {sport: 68, dport: 67, payload: {dhcp: "release", chaddr: net.node("PC1").ifaces.eth0.mac, ciaddr: "10.0.0.1"}}}};
  net.node("PC1").send("eth0", rel); net.run(net.time + 1);
  assert.equal(get(net).bindings.some(x => x.port === "p2"), false, "released");
});

test("binding is per VLAN: snooping limited to listed VLANs ignores the rest", () => {
  const net = boot({vlans: [20]}, 40);
  assert.equal(get(net).bindings.length, 0, "VLAN 1 is not snooped");
});

test("dynamic ARP inspection: a bound host's ARP passes, a host with no binding is dropped, trusted ports are not checked", () => {
  const net = boot({arpInspection: {vlans: [1], trusted: ["p1"]}}, 3600);
  assert.equal(ping(net, "PC1", "10.0.0.1").ok, true, "SRV is behind the trusted port, PC1 is bound");
  assert.equal(ping(net, "ATT", "10.0.0.1", {timeout: 4}).ok, false, "ATT has a fixed address and no binding: its ARP is dropped");
  const c = get(net).arpInspection.counters[1]; assert.ok(c.forwarded >= 1); assert.ok(c.dropped >= 1);
  assert.equal(net.node("ATT").arp.has("10.0.0.1"), false);
  // and an untrusted server port is checked like any other: its ARP replies have no binding
  const n2 = boot({arpInspection: {vlans: [1]}}, 3600); assert.equal(ping(n2, "PC1", "10.0.0.1", {timeout: 3}).ok, false, "dhcp snooping trust is not ARP inspection trust");
});

test("dynamic ARP inspection: spoofing another host's address is dropped even by a bound host", () => {
  const net = boot({arpInspection: {vlans: [1]}}, 3600);
  const mac = net.node("PC1").ifaces.eth0.mac, seen = [];
  net.taps.add((n, i, f) => { if (n.name === "SW" && i === "p1" && f.type === "arp") seen.push(f.arp.spa); });
  net.node("PC1").send("eth0", {src: mac, dst: "ff:ff:ff:ff:ff:ff", type: "arp", arp: {op: "request", sha: mac, spa: "10.0.0.250", tha: "00:00:00:00:00:00", tpa: "10.0.0.1"}});
  net.run(net.time + 1);
  assert.equal(seen.includes("10.0.0.250"), false, "forged sender address never leaves the switch");
});

test("ARP rate limit: too many ARP packets in a second err-disables the port (cause arp-inspection); the default is 15 pps", () => {
  const net = boot({arpInspection: {vlans: [1], limit: {p2: 3}}}, 3600);
  const sw = net.node("SW"), mac = net.node("PC1").ifaces.eth0.mac, ip = get(net).bindings.find(x => x.port === "p2").ip;
  const arp = () => sw.receive("p2", {src: mac, dst: "ff:ff:ff:ff:ff:ff", type: "arp", arp: {op: "request", sha: mac, spa: ip, tha: "00:00:00:00:00:00", tpa: "10.0.0.1"}});
  for (let i = 0; i < 3; i++) arp(); assert.equal(sw.errdisabledPorts().length, 0, "three are fine");
  arp(); assert.deepEqual(sw.errdisabledPorts().map(e => [e.port, e.cause]), [["p2", "arp-inspection"]]);
  const net2 = boot({arpInspection: {vlans: [1]}}, 3600), sw2 = net2.node("SW");
  const arp2 = () => sw2.receive("p2", {src: mac, dst: "ff:ff:ff:ff:ff:ff", type: "arp", arp: {op: "request", sha: net2.node("PC1").ifaces.eth0.mac, spa: get(net2).bindings.find(x => x.port === "p2").ip, tha: "00:00:00:00:00:00", tpa: "10.0.0.1"}});
  for (let i = 0; i < 15; i++) arp2(); assert.equal(sw2.errdisabledPorts().length, 0); arp2(); assert.equal(sw2.errdisabledPorts()[0].cause, "arp-inspection");
});

test("DHCP rate limit: more than N DHCP packets in a second from an untrusted port err-disables it (dhcp-rate-limit)", () => {
  const net = Network.fromSpec(spec({rateLimit: {p3: 2}})); net.run(3);
  const sw = net.node("SW"), mac = net.node("ATT").ifaces.eth0.mac;
  const disc = () => sw.receive("p3", {src: mac, dst: "ff:ff:ff:ff:ff:ff", type: "ipv4", ip: {src: "0.0.0.0", dst: "255.255.255.255", ttl: 64, proto: "udp", udp: {sport: 68, dport: 67, payload: {dhcp: "discover", xid: 1, chaddr: mac}}}});
  disc(); disc(); assert.equal(sw.errdisabledPorts().length, 0); disc();
  assert.deepEqual(sw.errdisabledPorts().map(e => [e.port, e.cause]), [["p3", "dhcp-rate-limit"]]);
  assert.equal(sw.ifaces.p3.link.up, false);
});

test("IP source guard: a bound source passes, a forged one is dropped and counted, DHCP discovery still passes", () => {
  const net = boot({ipSourceGuard: ["p2", "p3"]}, 3600);
  const sw = net.node("SW"), mac = net.node("PC1").ifaces.eth0.mac, ip = get(net).bindings.find(x => x.port === "p2").ip, srvMac = net.node("SRV").ifaces.eth0.mac;
  const sent = []; net.taps.add((n, i, f) => { if (n.name === "SW" && i === "p1" && f.type === "ipv4" && f.ip.proto === "udp" && f.ip.udp.dport === 9) sent.push(f.ip.src); });
  const udp = src => net.node("PC1").send("eth0", {src: mac, dst: srvMac, type: "ipv4", ip: {src, dst: "10.0.0.1", ttl: 64, proto: "udp", udp: {sport: 5000, dport: 9, payload: {}}}});
  udp(ip); udp("10.0.0.55"); net.run(net.time + 1);
  assert.deepEqual(sent, [ip]);
  assert.equal(get(net).ipSourceGuard.find(x => x.port === "p2").dropped, 1);
  assert.equal(ping(net, "ATT", "10.0.0.1", {timeout: 3}).ok, false, "ATT has a fixed address that is not bound to p3");
  assert.ok(get(net).ipSourceGuard.find(x => x.port === "p3").dropped >= 1);
  assert.equal(get(net).bindings.length, 2, "DHCP clients got their addresses (their DISCOVER passed the guard)");
});

test("spec checks for the extras", () => {
  const bad = f => { const s = spec(); f(s.nodes[0].dhcpSnooping); return validateSpec(s).errors.map(e => e.message).join("\n"); };
  assert.equal(bad(d => { d.vlans = [10]; d.rateLimit = {p2: 15}; d.arpInspection = {vlans: [10], trusted: ["p1"], limit: {p2: 20}}; d.ipSourceGuard = ["p2"]; }), "");
  assert.match(bad(d => { d.vlans = [0]; }), /list of VLAN numbers/);
  assert.match(bad(d => { d.rateLimit = {p2: 0}; }), /packets per second/);
  assert.match(bad(d => { d.ipSourceGuard = ["p1"]; }), /not trusted/);
  assert.match(bad(d => { d.arpInspection = {}; }), /list of VLAN numbers/);
});

// Static ARP access lists (`arp access-list`, `ip arp inspection filter NAME vlan N [static]`)
test("a static ARP ACL entry lets a fixed-address host through DAI with no binding; others are still checked", () => {
  const mac = boot({}, 3600).node("ATT").ifaces.eth0.mac;
  const acls = {HOSTS: [{action: "permit", ip: "10.0.0.77", mac}]};
  // with the filter (not static), ATT's ARP matches a permit entry and passes: SRV (untrusted here) answers
  const net = boot({arpInspection: {vlans: [1], trusted: ["p1"], acls, filters: {1: {acl: "HOSTS"}}}}, 3600);
  assert.equal(ping(net, "ATT", "10.0.0.1").ok, true, "ARP matching a permit entry passes with no binding");
  assert.equal(ping(net, "PC1", "10.0.0.1").ok, true, "not static: a bound client still passes through the bindings");
  const c = get(net).arpInspection.counters[1]; assert.ok(c.aclPermits >= 1); assert.ok(c.dhcpPermits >= 1);
  // without the filter the same host is dropped
  assert.equal(ping(boot({arpInspection: {vlans: [1], trusted: ["p1"], acls}}, 3600), "ATT", "10.0.0.1", {timeout: 4}).ok, false, "a list nobody applied does nothing");
  // the entry names the sender MAC and IP together: a different address from the same MAC is not permitted
  const forged = boot({arpInspection: {vlans: [1], trusted: ["p1"], acls: {HOSTS: [{action: "permit", ip: "10.0.0.78", mac}]}, filters: {1: {acl: "HOSTS"}}}}, 3600);
  assert.equal(ping(forged, "ATT", "10.0.0.1", {timeout: 4}).ok, false, "IP does not match the entry");
});

test("static ARP ACL: with `static` the ACL is the only check, bindings are not consulted; deny entries and first match", () => {
  const mac = boot({}, 3600).node("ATT").ifaces.eth0.mac, pc1 = boot({}, 3600).node("PC1").ifaces.eth0.mac;
  const acls = {HOSTS: [{action: "permit", ip: "10.0.0.77", mac}]};
  const net = boot({arpInspection: {vlans: [1], trusted: ["p1"], acls, filters: {1: {acl: "HOSTS", static: true}}}}, 3600);
  assert.equal(ping(net, "ATT", "10.0.0.1").ok, true, "permitted by the list");
  assert.equal(ping(net, "PC1", "10.0.0.1", {timeout: 4}).ok, false, "PC1 has a valid binding but the static list does not permit it");
  const c = get(net).arpInspection.counters[1]; assert.ok(c.aclDrops >= 1); assert.equal(c.dhcpPermits, 0);
  // a deny entry first beats a later permit; without static it falls back to the binding (PC1 is bound), with static it is dropped
  const denyFirst = {HOSTS: [{action: "deny", ip: "any", mac}, {action: "permit", ip: "any", mac: "any"}]};
  assert.equal(ping(boot({arpInspection: {vlans: [1], trusted: ["p1"], acls: denyFirst, filters: {1: {acl: "HOSTS", static: true}}}}, 3600), "ATT", "10.0.0.1", {timeout: 4}).ok, false);
  const open = boot({arpInspection: {vlans: [1], trusted: ["p1"], acls: {HOSTS: [{action: "deny", ip: "any", mac: pc1}]}, filters: {1: {acl: "HOSTS"}}}}, 3600);
  assert.equal(ping(open, "PC1", "10.0.0.1").ok, true, "denied by the list but not static: the binding check still passes a bound client");
});

test("spec checks for static ARP ACLs", () => {
  const bad = f => { const s = spec(); s.nodes[0].dhcpSnooping.arpInspection = {vlans: [1]}; f(s.nodes[0].dhcpSnooping.arpInspection); return validateSpec(s).errors.map(e => e.message).join("\n"); };
  assert.equal(bad(a => { a.acls = {H: [{action: "permit", ip: "any", mac: "any"}]}; a.filters = {1: {acl: "H", static: true}}; }), "");
  assert.equal(bad(a => { a.filters = {1: {acl: "NOPE"}}; }), "", "an undefined list is allowed (a deleted list leaves the filter behind)");
  { const s = spec(); s.nodes[0].dhcpSnooping.arpInspection = {vlans: [1], filters: {1: {acl: "NOPE"}}}; assert.match(validateSpec(s).warnings.map(e => e.message).join("\n"), /matches nothing/); }
  assert.match(bad(a => { a.acls = {H: [{action: "allow", ip: "any", mac: "any"}]}; }), /needs "action"/);
  assert.match(bad(a => { a.acls = {H: [{action: "permit", ip: "10.0.0.1", mac: "0000.0c11.2233"}]}; }), /needs "action"/);
  assert.match(bad(a => { a.acls = {H: []}; a.filters = {5000: {acl: "H"}}; }), /VLAN number/);
});

// DHCP option 82 (RFC 3046; teaching model)
const seen82 = (net, node, iface) => { const out = []; net.taps.add((n, i, f) => { if (n.name === node && i === iface && f.type === "ipv4" && f.ip.proto === "udp" && f.ip.udp.payload?.dhcp) out.push(f.ip.udp.payload); }); return out; };
function boot82(snoop, serverKind = "server", svc = {}) {
  const s = spec(snoop, 3600);
  if (serverKind === "router") { const n = s.nodes.find(x => x.name === "SRV"); n.kind = "router"; n.services = {...n.services, ...svc}; }
  const net = Network.fromSpec(s);
  const toSrv = seen82(net, "SW", "p1"), toPc = seen82(net, "SW", "p2");   // (a tap fires on the sending side: what the switch sends toward the server and toward PC1)
  net.run(4); return {net, toSrv, toPc};
}

test("option 82: the switch adds circuit ID (VLAN + port) and remote ID (its MAC) to client messages from untrusted ports and removes it from the replies", () => {
  const {net, toSrv, toPc} = boot82({option82: true});
  const reqs = toSrv.filter(m => m.chaddr === net.node("PC1").ifaces.eth0.mac && ["discover", "request"].includes(m.dhcp));
  assert.ok(reqs.length >= 2); assert.ok(reqs.every(m => m.relayInfo));
  assert.equal(reqs[0].relayInfo.circuitId, "01:04:00:01:00:02", "sub-option 1, length 4, VLAN 1, port 2");
  assert.match(reqs[0].relayInfo.remoteId, /^02:08:00:06(:[0-9a-f]{2}){6}$/);
  assert.equal(toPc.filter(m => ["offer", "ack"].includes(m.dhcp)).some(m => m.relayInfo), false, "removed before the client");
  assert.equal(get(net).bindings.length, 2, "clients still got their leases (a plain server echoes the option)");
  const o = get(net).option82; assert.ok(o.insertion && o.inserted >= 4 && o.removed >= 4);
});

test("option 82: off unless asked for (older specs and the Linux-validated scenario never see it)", () => {
  const {toSrv} = boot82({});
  assert.equal(toSrv.some(m => m.relayInfo), false);
});

test("option 82: a client message that already carries it on an untrusted port is dropped, unless allow-untrusted", () => {
  for (const [allow, passed] of [[false, false], [true, true]]) {
    const net = Network.fromSpec(spec({option82: true, ...(allow ? {option82AllowUntrusted: true} : {})}, 3600)); net.run(1);
    const got = seen82(net, "SW", "p1"), mac = net.node("ATT").ifaces.eth0.mac;
    net.node("ATT").send("eth0", {src: mac, dst: "ff:ff:ff:ff:ff:ff", type: "ipv4", ip: {src: "0.0.0.0", dst: "255.255.255.255", ttl: 64, proto: "udp", udp: {sport: 68, dport: 67, payload: {dhcp: "discover", xid: 99, chaddr: mac, relayInfo: {circuitId: "x", remoteId: "y"}}}}});
    net.run(net.time + 1);
    assert.equal(got.some(m => m.xid === 99), passed, allow ? "allowed through untouched" : "dropped");
    if (!allow) assert.equal(get(net).option82.dropped, 1);
  }
});

test("option 82: the drop rule does not depend on insertion; the two settings are independent", () => {
  const inject = snoop => {
    const net = Network.fromSpec(spec(snoop, 3600)); net.run(1);
    const got = seen82(net, "SW", "p1"), mac = net.node("ATT").ifaces.eth0.mac;
    net.node("ATT").send("eth0", {src: mac, dst: "ff:ff:ff:ff:ff:ff", type: "ipv4", ip: {src: "0.0.0.0", dst: "255.255.255.255", ttl: 64, proto: "udp", udp: {sport: 68, dport: 67, payload: {dhcp: "discover", xid: 99, chaddr: mac, relayInfo: {circuitId: "x", remoteId: "y"}}}}});
    net.run(net.time + 1); return {net, passed: got.some(m => m.xid === 99)};
  };
  const off = inject({option82: false});
  assert.equal(off.passed, false, "insertion off, allow-untrusted off: dropped (the real-switch default)");
  assert.equal(get(off.net).option82.dropped, 1); assert.deepEqual([get(off.net).option82.insertion, get(off.net).option82.allowUntrusted], [false, false]);
  const offAllow = inject({option82: false, option82AllowUntrusted: true});
  assert.equal(offAllow.passed, true, "insertion off, allow-untrusted on: accepted untouched");
  const onlyAllow = inject({option82AllowUntrusted: true}); assert.equal(onlyAllow.passed, true);
  // insertion off in a modelled spec: nothing is inserted into a clean client message, and nothing is dropped
  const {toSrv, net} = boot82({option82: false});
  assert.equal(toSrv.some(m => m.relayInfo), false); assert.equal(get(net).bindings.length, 2); assert.equal(get(net).option82.dropped, 0);
});

test("option 82: a spec with neither key (older specs, the validated scenario) touches and drops nothing, whatever the client sends", () => {
  const r = inject0();
  assert.equal(r.passed, true); assert.deepEqual([r.o.insertion, r.o.allowUntrusted, r.o.dropped], [false, true, 0]);
  function inject0() {
    const net = Network.fromSpec(spec({}, 3600)); net.run(1);
    const got = seen82(net, "SW", "p1"), mac = net.node("ATT").ifaces.eth0.mac;
    net.node("ATT").send("eth0", {src: mac, dst: "ff:ff:ff:ff:ff:ff", type: "ipv4", ip: {src: "0.0.0.0", dst: "255.255.255.255", ttl: 64, proto: "udp", udp: {sport: 68, dport: 67, payload: {dhcp: "discover", xid: 99, chaddr: mac, relayInfo: {circuitId: "x", remoteId: "y"}}}}});
    net.run(net.time + 1); return {passed: got.some(m => m.xid === 99), o: get(net).option82};
  }
});

test("option 82: a router server drops giaddr 0.0.0.0 with option 82 unless trust-all; a plain server accepts it", () => {
  const without = boot82({option82: true}, "router", {});
  assert.equal(get(without.net).bindings.length, 0, "no lease: the router discards the messages");
  const trusting = boot82({option82: true}, "router", {dhcpRelayTrustAll: true});
  assert.equal(get(trusting.net).bindings.length, 2, "trust-all: leases as usual");
  const off = boot82({}, "router", {});
  assert.equal(get(off.net).bindings.length, 2, "no option 82 inserted: nothing to distrust");
  const perIface = boot82({option82: true}, "router", {dhcpRelayTrusted: ["eth0"]});
  assert.equal(get(perIface.net).bindings.length, 2, "trusted on the receiving interface: leases as usual");
  const wrongIface = Network.fromSpec((() => { const s = spec({option82: true}, 3600); const n = s.nodes.find(x => x.name === "SRV"); n.kind = "router"; n.ifaces = {...n.ifaces, eth1: "10.9.9.1/24"}; n.services = {...n.services, dhcpRelayTrusted: ["eth1"]}; return s; })());
  wrongIface.run(4); assert.equal(get(wrongIface).bindings.length, 0, "trust on another interface does not help");
});

test("spec checks for option 82", () => {
  const bad = f => { const s = spec(); f(s.nodes[0].dhcpSnooping); return validateSpec(s).errors.map(e => e.message).join("\n"); };
  assert.equal(bad(d => { d.option82 = true; d.option82AllowUntrusted = true; }), "");
  assert.equal(bad(d => { d.option82AllowUntrusted = true; }), "", "allow-untrusted stands on its own");
  assert.equal(bad(d => { d.option82 = false; }), "");
  assert.match(bad(d => { d.option82 = "yes"; }), /true or false/);
  const s = spec(); s.nodes[1].services.dhcpRelayTrustAll = true; assert.match(validateSpec(s).errors.map(e => e.message).join("\n"), /on a router/);
  const t = spec(); t.nodes[1].kind = "router"; t.nodes[1].services.dhcpRelayTrusted = ["eth0"]; assert.equal(validateSpec(t).errors.length, 0);
  t.nodes[1].services.dhcpRelayTrusted = ["eth9"]; assert.match(validateSpec(t).errors.map(e => e.message).join("\n"), /dhcpRelayTrusted lists the router's own interfaces/);
  const u = spec(); u.nodes[1].services.dhcpRelayTrusted = ["eth0"]; assert.match(validateSpec(u).errors.map(e => e.message).join("\n"), /dhcpRelayTrusted/, "not on a plain server");
});

test("a filter that names a missing ARP list matches nothing: bindings decide, with static everything is dropped", () => {
  const mac = boot({}, 3600).node("ATT").ifaces.eth0.mac;
  const loose = boot({arpInspection: {vlans: [1], trusted: ["p1"], filters: {1: {acl: "GONE"}}}}, 3600);
  assert.equal(ping(loose, "PC1", "10.0.0.1").ok, true, "a bound client passes through the bindings");
  assert.equal(ping(loose, "ATT", "10.0.0.1", {timeout: 4}).ok, false, "no entry to permit the fixed-address host");
  const strict = boot({arpInspection: {vlans: [1], trusted: ["p1"], filters: {1: {acl: "GONE", static: true}}}}, 3600);
  assert.equal(ping(strict, "PC1", "10.0.0.1", {timeout: 4}).ok, false, "static with no list: everything is dropped");
  assert.ok(mac);
});

test("dynamic ARP inspection validate: src-mac, dst-mac and ip drop ARP that disagrees with itself, and count why", () => {
  const net = boot({arpInspection: {vlans: [1], trusted: ["p1"], validate: ["src-mac", "dst-mac", "ip"]}}, 3600);
  assert.equal(ping(net, "PC1", "10.0.0.1").ok, true, "ordinary ARP passes all three");
  const sw = net.node("SW"), mac = net.node("PC1").ifaces.eth0.mac, ip = get(net).bindings.find(x => x.port === "p2").ip;
  const other = "02:00:00:00:00:99", srv = net.node("SRV").ifaces.eth0.mac;
  const before = get(net).arpInspection.counters[1];
  const arp = (src, dst, body) => sw.receive("p2", {src, dst, type: "arp", arp: {op: "request", sha: mac, spa: ip, tha: "00:00:00:00:00:00", tpa: "10.0.0.1", ...body}});
  arp(other, "ff:ff:ff:ff:ff:ff", {});                                                          // source MAC is not the sender MAC
  arp(mac, srv, {op: "reply", tha: other});                                                      // reply: destination MAC is not the target MAC
  arp(mac, srv, {op: "reply", tha: srv, tpa: "224.0.0.1"});                                      // reply: multicast target address
  arp(mac, "ff:ff:ff:ff:ff:ff", {spa: "0.0.0.0"});                                               // sender address 0.0.0.0
  const after = get(net).arpInspection.counters[1];
  const more = k => after[k] - before[k];   // the clients' own address probes (sender 0.0.0.0) are in the count already
  assert.deepEqual([more("srcMacDrops"), more("dstMacDrops"), more("ipDrops")], [1, 1, 2]);
  assert.equal(after.dropped - before.dropped, 4);
  arp(mac, "ff:ff:ff:ff:ff:ff", {tpa: "224.0.0.1"});   // a request's target address is not checked
  assert.equal(get(net).arpInspection.counters[1].ipDrops, after.ipDrops);
});

test("dynamic ARP inspection validate: only the named checks, only on untrusted ports, and the spec is checked", () => {
  const net = boot({arpInspection: {vlans: [1], trusted: ["p1"], validate: ["dst-mac"]}}, 3600), sw = net.node("SW");
  const mac = net.node("PC1").ifaces.eth0.mac, ip = get(net).bindings.find(x => x.port === "p2").ip, count = () => get(net).arpInspection.counters[1];
  const forged = port => sw.receive(port, {src: "02:00:00:00:00:99", dst: "ff:ff:ff:ff:ff:ff", type: "arp", arp: {op: "request", sha: mac, spa: ip, tha: "00:00:00:00:00:00", tpa: "10.0.0.1"}});
  const dropped = count().dropped;
  forged("p2"); forged("p1");
  assert.equal(count().dropped, dropped); assert.equal(count().srcMacDrops, 0);
  assert.equal(validateSpec(spec({arpInspection: {vlans: [1], validate: ["src-mac"]}})).errors.length, 0);
  assert.match(JSON.stringify(validateSpec(spec({arpInspection: {vlans: [1], validate: ["mac"]}})).errors), /validate/);
});
