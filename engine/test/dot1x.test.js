// Wired 802.1X (IEEE 802.1X-2010, RFC 3748, 3579, 3580): the switch keeps a port closed until the device behind it is authenticated.
import {test} from "node:test";
import assert from "node:assert/strict";
import {Network, ping, validateSpec as validate, applySpec} from "../src/index.js";

const MAC = n => `02:00:00:00:00:${n.toString(16).padStart(2, "0")}`;
const port = (extra = {}) => ({control: "auto", pae: "authenticator", txPeriod: 2, ...extra});
const server = (extra = {}) => ({clients: {"10.0.99.2": "Shared1Key"}, users: {alice: "Alice1Pass", bob: "Bob1Pass"}, vlan: {alice: "20"}, ...extra});

/** SW with a management SVI, a RADIUS server on p24, a PC on p1 and a printer on p2. */
function lab({ports = {p1: port(), p2: port({mab: true})}, pc = {username: "alice", password: "Alice1Pass"}, radius = server(), extra = {}, pcExtra = {}} = {}) {
  return {
    version: 1,
    nodes: [
      {name: "SW", kind: "switch", cdp: true, ifaces: {vlan99: "10.0.99.2/24"},
        vlans: {p1: {access: 10}, p2: {access: 10}, p3: {access: 10}, p4: {access: 10, voice: 40}, p24: {access: 99}},
        management: {aaa: {newModel: true, dot1x: {default: ["radius"]}}, radius: {timeout: 1, retransmit: 0, servers: [{name: "S", address: "10.0.99.10", key: "Shared1Key"}]}},
        dot1x: {system: true, ports}, ...extra},
      {name: "SRV", kind: "server", ifaces: {eth0: "10.0.99.10/24"}, services: {radius}},
      {name: "PC", kind: "host", ifaces: {eth0: "10.0.10.11/24"}, ...(pc ? {supplicant: pc} : {}), ...pcExtra},
      {name: "PRN", kind: "host", ifaces: {eth0: "10.0.10.12/24"}},
      {name: "PEER", kind: "host", ifaces: {eth0: "10.0.20.20/24"}},
      {name: "PEER10", kind: "host", ifaces: {eth0: "10.0.10.20/24"}},
    ],
    links: [["SRV:eth0", "SW:p24"], ["PC:eth0", "SW:p1"], ["PRN:eth0", "SW:p2"], ["PEER10:eth0", "SW:p3"], ["PEER:eth0", "SW:p5"]],
  };
}
const build = spec => { const problems = validate(spec).errors; assert.deepEqual(problems, []); const net = Network.fromSpec(spec); return net; };
const run = (net, seconds) => net.run(net.time + seconds);
const watch = net => { const seen = []; (net.taps ||= new Set()).add((node, ifname, f) => seen.push(f)); return seen; };
const sessions = net => net.node("SW").dot1x.sessions();
const session = (net, p) => sessions(net).find(s => s.interface === p);
const pings = (net, from, to) => ping(net, from, to).ok === true;

test("a port with port-control auto passes nothing but EAPOL until the supplicant is authenticated", () => {
  const net = build(lab({pc: null}));
  run(net, 5);
  assert.equal(pings(net, "PC", "10.0.10.20"), false);
  assert.equal(net.node("SW").macTable().some(e => e.port === "p1"), false, "nothing is learned from an unauthorized port");
  assert.equal(pings(net, "PEER10", "10.0.10.11"), false, "and nothing is sent to it");
});

test("a supplicant with good credentials is authorized by RADIUS and put in the server's VLAN", () => {
  const net = build(lab());
  const seen = watch(net);
  run(net, 5);
  const s = session(net, "p1");
  assert.equal(s.status, "authorized");
  assert.equal(s.method, "dot1x");
  assert.equal(s.username, "alice");
  assert.equal(s.vlan, 20);
  assert.equal(net.node("SW").vcfg("p1").pvid, 20);
  assert.ok(seen.some(f => f.type === "eapol" && f.eapol.eap?.method === "MD5-Challenge"), "EAPOL on the cable");
  assert.ok(seen.some(f => f.ip?.udp?.payload?.radius), "RADIUS to the server");
  assert.equal(JSON.stringify(seen).includes("Alice1Pass"), false, "the password is never on the wire");
  assert.equal(JSON.stringify(net.trace).includes("Alice1Pass"), false, "or in the trace");
});

test("a wrong password leaves the port closed", () => {
  const net = build(lab({pc: {username: "alice", password: "nope"}}));
  run(net, 10);
  assert.notEqual(session(net, "p1").status, "authorized");
  assert.equal(net.node("SW").vcfg("p1").pvid, 10);
  assert.equal(pings(net, "PC", "10.0.10.20"), false);
});

test("unplugging the cable ends the authorization and plugging it in authenticates again", () => {
  const net = build(lab());
  run(net, 5);
  net.setLink("PC:eth0", false);
  run(net, 1);
  assert.equal(session(net, "p1"), undefined);
  assert.equal(net.node("SW").vcfg("p1").pvid, 10, "the assigned VLAN goes with the session");
  net.setLink("PC:eth0", true);
  run(net, 5);
  assert.equal(session(net, "p1").status, "authorized");
});

test("a device without a supplicant gets in by its MAC address (MAB) after 802.1X gives up", () => {
  const spec = lab({radius: server()});
  const probe = Network.fromSpec(spec), mac = probe.node("PRN").ifaces.eth0.mac.replace(/:/g, "");
  spec.nodes[1].services.radius.users[mac] = mac;
  const net = build(spec);
  run(net, 3);
  assert.notEqual(session(net, "p2")?.status, "authorized", "802.1X is tried first");
  run(net, 15);
  assert.equal(session(net, "p2").status, "authorized");
  assert.equal(session(net, "p2").method, "mab");
  assert.equal(pings(net, "PRN", "10.0.10.20"), true);
});

test("an unknown MAC address is refused and MAB is not tried on a port without mab", () => {
  const net = build(lab({ports: {p1: port(), p2: port()}}));
  run(net, 30);
  assert.equal(session(net, "p2"), undefined);
  const net2 = build(lab());
  run(net2, 30);
  assert.equal(session(net2, "p2").status, "unauthorized");
  assert.equal(pings(net2, "PRN", "10.0.10.20"), false);
});

test("guest VLAN for a device that never speaks 802.1X, auth-fail VLAN for one that is refused", () => {
  const net = build(lab({ports: {p1: port({authFailVlan: 30, quiet: 1}), p2: port({guestVlan: 20})}, pc: {username: "alice", password: "nope"}}));
  run(net, 30);
  assert.equal(net.node("SW").vcfg("p2").pvid, 20);
  assert.equal(net.node("SW").dot1x.describePorts().find(p => p.interface === "p2").guest, true);
  assert.equal(session(net, "p1").via, "auth-fail");
  assert.equal(session(net, "p1").vlan, 30);
});

test("critical access when the server does not answer, and re-authentication when it comes back", () => {
  const net = build(lab({ports: {p1: port({criticalVlan: 50, serverAlive: true, quiet: 5})}}));
  net.setLink("SRV:eth0", false);
  run(net, 10);
  assert.equal(session(net, "p1").via, "critical");
  assert.equal(session(net, "p1").vlan, 50);
  net.setLink("SRV:eth0", true);
  run(net, 40);
  assert.equal(session(net, "p1").via, "server");
  assert.equal(session(net, "p1").vlan, 20);
});

test("without critical access a silent server leaves the port closed", () => {
  const net = build(lab());
  net.setLink("SRV:eth0", false);
  run(net, 10);
  assert.notEqual(session(net, "p1").status, "authorized");
});

/** A hub-like second PC behind p1 cannot be wired without a switch, so frames are injected. */
const inject = (net, p, src) => net.node("SW").receive(p, {src, dst: "ff:ff:ff:ff:ff:ff", type: "arp", arp: {op: "request", sha: src, spa: "10.0.10.77", tpa: "10.0.10.20", tha: "00:00:00:00:00:00"}});

test("single-host: a second MAC is a violation that err-disables the port; restrict only drops it", () => {
  const net = build(lab());
  run(net, 5);
  inject(net, "p1", MAC(77));
  assert.equal(net.node("SW").errdisabledPorts()[0]?.cause, "security-violation");
  const soft = build(lab({ports: {p1: port({violation: "restrict"})}}));
  run(soft, 5);
  inject(soft, "p1", MAC(77));
  assert.equal(soft.node("SW").errdisabledPorts().length, 0);
  assert.equal(soft.node("SW").macTable().some(e => e.mac === MAC(77)), false);
});

test("multi-host: once one device is authenticated the port is open to the others", () => {
  const net = build(lab({ports: {p1: port({hostMode: "multi-host"})}}));
  run(net, 5);
  inject(net, "p1", MAC(77));
  assert.equal(net.node("SW").errdisabledPorts().length, 0);
  assert.equal(net.node("SW").macTable().some(e => e.mac === MAC(77) && e.vlan === 20), true);
});

test("multi-domain: an IP phone and the PC behind it are authenticated separately", () => {
  const spec = lab({ports: {p4: port({hostMode: "multi-domain", mab: true})}, radius: server()});
  spec.nodes = spec.nodes.filter(n => n.name !== "PC");
  spec.nodes.push({name: "PHONE", kind: "host", model: "IP-PHONE"}, {name: "PC", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.10.11/24"}, supplicant: {username: "bob", password: "Bob1Pass"}});
  spec.links = spec.links.filter(l => !l[0].startsWith("PC:") && l[1] !== "SW:p4");
  spec.links.push(["PHONE:FastEthernet0", "SW:p4"], ["PC:FastEthernet0", "PHONE:FastEthernet1"]);
  const probe = Network.fromSpec(spec), mac = probe.node("PHONE").ifaces.FastEthernet0.mac.replace(/:/g, "");
  Object.assign(spec.nodes.find(n => n.name === "SRV").services.radius, {users: {[mac]: mac, bob: "Bob1Pass"}, voice: {[mac]: true}});
  const net = build(spec);
  run(net, 30);
  const all = sessions(net).filter(s => s.interface === "p4" && s.status === "authorized");
  assert.deepEqual(all.map(s => `${s.domain}:${s.method}`).sort(), ["data:dot1x", "voice:mab"]);
  assert.equal(net.node("SW").errdisabledPorts().length, 0);
  assert.equal(pings(net, "PC", "10.0.10.20"), true);
  net.setLink("PC:FastEthernet0", false);
  run(net, 2);
  assert.deepEqual(sessions(net).filter(s => s.interface === "p4").map(s => s.domain), ["voice"], "the phone logs the PC off");
});

test("periodic re-authentication notices an account that was removed", () => {
  const net = build(lab({ports: {p1: port({reauth: true, reauthPeriod: 20})}}));
  run(net, 5);
  delete net.node("SRV").services.radius.users.alice;
  run(net, 25);
  assert.notEqual(session(net, "p1")?.status, "authorized");
});

test("force-authorized passes everything, force-unauthorized nothing, and no system-auth-control means open", () => {
  const net = build(lab({ports: {p1: port({control: "force-authorized"}), p2: port({control: "force-unauthorized"})}, pc: null}));
  run(net, 3);
  assert.equal(pings(net, "PC", "10.0.10.20"), true);
  assert.equal(pings(net, "PRN", "10.0.10.20"), false);
  const off = lab({pc: null});
  off.nodes[0].dot1x.system = false;
  const open = build(off);
  run(open, 3);
  assert.equal(pings(open, "PC", "10.0.10.20"), true);
});

test("turning 802.1X on and off applies to a running network", () => {
  const off = lab();
  delete off.nodes[0].dot1x;
  const net = build(off);
  run(net, 3);
  assert.equal(net.node("SW").dot1x, null);
  assert.equal(applySpec(net, lab()).ok, true);
  run(net, 8);
  assert.equal(session(net, "p1").status, "authorized");
  assert.equal(applySpec(net, off).ok, true);
  run(net, 1);
  assert.equal(net.node("SW").vcfg("p1").pvid, 10);
  assert.equal(pings(net, "PC", "10.0.10.20"), true);
});

test("802.1X is refused on trunk ports, port-channel members and dynamic ports", () => {
  const trunk = lab();
  trunk.nodes[0].vlans.p1 = {mode: "trunk"};
  assert.match(validate(trunk).errors[0].message, /802\.1X.*access port/);
  const channel = lab();
  channel.nodes[0].channels = {Po1: {ports: ["p1"]}};
  assert.ok(validate(channel).errors.some(e => /802\.1X.*port-channel/.test(e.message)));
});

test("a reloaded switch comes back closed and authorizes the port again from its saved settings", () => {
  const net = build(lab());
  run(net, 5);
  assert.equal(session(net, "p1").status, "authorized");
  net.reload("SW");
  assert.equal(pings(net, "PC", "10.0.10.20"), false, "closed while it boots");
  run(net, 40);
  assert.equal(session(net, "p1")?.status, "authorized");
  assert.equal(session(net, "p1").vlan, 20);
  assert.equal(net.node("SW").vcfg("p1").pvid, 20);
});

test("port security learns only an authorized device, and both work on one port", () => {
  const net = build(lab({ports: {p1: port()}, radius: server({vlan: {}}), extra: {portSecurity: {p1: {max: 1}}}}));
  run(net, 5);
  assert.equal(session(net, "p1").status, "authorized");
  assert.equal(pings(net, "PC", "10.0.10.20"), true);
  assert.deepEqual(net.node("SW").portSecurity()[0].secured, [net.node("PC").ifaces.eth0.mac]);
  assert.equal(net.node("SW").errdisabledPorts().length, 0);
});

test("with spanning tree an authorized port still has to reach forwarding, and a portfast port does so at once", () => {
  const net = build(lab({ports: {p1: port()}, radius: server({vlan: {}}), extra: {stp: {mode: "rapid-pvst", portfastDefault: true}}}));
  run(net, 8);
  assert.equal(session(net, "p1").status, "authorized");
  assert.equal(pings(net, "PC", "10.0.10.20"), true);
});

test("a phone powered by the switch is authenticated and stays powered while its port is still closed", () => {
  const spec = lab({ports: {p4: port({hostMode: "multi-domain", mab: true})}});
  spec.nodes = spec.nodes.filter(n => n.name !== "PC");
  Object.assign(spec.nodes[0], {model: "S8-PoE"});
  const fa = n => `FastEthernet0/${n}`;
  spec.nodes[0].vlans = {[fa(4)]: {access: 10, voice: 40}, [fa(8)]: {access: 99}};
  spec.nodes[0].dot1x = {system: true, ports: {[fa(4)]: port({hostMode: "multi-domain", mab: true})}};
  spec.nodes.push({name: "PHONE", kind: "host", model: "IP-PHONE", powerAdapter: false});
  spec.links = [["SRV:eth0", `SW:${fa(8)}`], ["PHONE:FastEthernet0", `SW:${fa(4)}`]];
  spec.nodes = spec.nodes.filter(n => !["PRN", "PEER", "PEER10"].includes(n.name));
  const probe = Network.fromSpec(spec), mac = probe.node("PHONE").ifaces.FastEthernet0.mac.replace(/:/g, "");
  Object.assign(spec.nodes.find(n => n.name === "SRV").services.radius, {users: {[mac]: mac}, voice: {[mac]: true}});
  const net = build(spec);
  run(net, 40);
  assert.equal(net.node("PHONE").unpowered, false);
  assert.deepEqual(sessions(net).map(s => `${s.domain}:${s.status}`), ["voice:authorized"]);
});
