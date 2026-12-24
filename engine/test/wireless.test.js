import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createHmac} from "node:crypto";
import {applySpec, loadSpec, validateSpec} from "../src/spec.js";
import {decodeApJoin} from "../src/ap-join.js";
import {describeRadius} from "../src/radius.js";
import {ping} from "../src/apps.js";
import {BEACON_INTERVAL, CHANNELS, derivePmk, derivePtk, keyMic, prfSha1} from "../src/wireless.js";

const network = ({secured = false, key = "password", vlan, dhcp = false, stationRange, hidden} = {}) => ({
  nodes: [
    {name: "AP", kind: "host", model: "AP", wlan: {ssid: "IEEE", channel: 6,
      security: secured ? {wpa2psk: "password"} : "open", ...(vlan ? {vlan} : {}), ...(hidden ? {hidden} : {})}, pos: [0, 0]},
    {name: "PC", kind: "host", model: "WPC", wifi: {ssid: "IEEE", ...(secured ? {psk: key} : {})},
      ifaces: {Wlan0: dhcp ? "dhcp" : "10.0.0.2/24"}, pos: [10, 0], ...(stationRange ? {range: stationRange} : {})},
    {name: "Server", kind: "server", ifaces: {[vlan ? `eth0.${vlan}` : "eth0"]: "10.0.0.1/24"},
      ...(dhcp ? {services: {dhcp: {range: ["10.0.0.10", "10.0.0.20"]}}} : {})},
  ],
  links: [["AP:Ethernet0", "Server:eth0"]],
});
function capture(spec) {
  const net = loadSpec(spec), seen = [];
  net.taps.add((node, port, frame) => seen.push({node: node.name, port, frame, time: net.time}));
  return {net, seen, state: () => net.wireless.stations()[0].state};
}

test("open BSS scans every channel, associates and carries ARP and ICMP", () => {
  const {net, seen, state} = capture(network());
  assert.equal(net.node("PC").ifaces.Wlan0.media, "wireless");
  net.run(.3);
  assert.equal(state(), "associated");
  assert.deepEqual(seen.filter(e => e.frame.wifi?.subtype === "Probe Request").map(e => e.frame.wifi.channel), CHANNELS);
  assert.equal(seen.filter(e => e.frame.wifi?.subtype === "Probe Response").length, 1);
  assert.ok(ping(net, "PC", "10.0.0.1").ok);
  assert.ok(ping(net, "Server", "10.0.0.2").ok);
  assert.ok(seen.some(e => e.frame.payload?.type === "arp"));
  assert.ok(seen.some(e => e.frame.payload?.ip?.proto === "icmp"));
  const times = seen.filter(e => e.frame.wifi?.subtype === "Beacon").map(e => e.time);
  assert.equal(times[1] - times[0], BEACON_INTERVAL);
});

test("WPA2 key derivation matches the published PBKDF2 and IEEE 802.11i Annex H PRF vectors", () => {
  assert.equal(derivePmk("password", "IEEE").toString("hex"), "f42c6fc52df0ebef9ebb4b90b38a5f902e83fe1b135a70e23aed762e9710a12e");
  assert.equal(derivePmk("ThisIsAPassword", "ThisIsASSID").toString("hex"), "0dc0d6eb90555ed6419756b9a15ec3e3209b63df707dd508d14581f8982721af");
  const key = Buffer.alloc(20, 0x0b), data = Buffer.from("Hi There");
  const prf = prfSha1(key, "prefix", data, 64);
  assert.equal(Buffer.from(prf).toString("hex"), "bcd4c650b30b9684951829e0d75f9d54b862175ed9f00606e17d8da35402ffee75df78c3d31e0f889f012120c0862beb67753e7439ae242edb8373698356cf5a");
  // RFC 2202 case 1, truncated to the first 16 octets as required for descriptor version 2.
  assert.equal(Buffer.from(keyMic(key, data)).toString("hex"), "b617318655057264e28bc0b6fb378c8e");
});

test("WPA2 uses RSN EAPOL-Key frames and only opens the data path after message 4", () => {
  const {net, seen, state} = capture(network({secured: true}));
  const client = net.node("PC");
  net.run(.155);
  assert.equal(state(), "handshake");
  assert.equal(client.linkUp(client.ifaces.Wlan0), false);
  net.run(.3);
  assert.equal(state(), "associated");
  const frames = seen.filter(e => e.frame.wifi?.message).map(e => e.frame);
  assert.deepEqual(frames.map(f => f.wifi.summary), [1, 2, 3, 4].map(n => `EAPOL-Key ${n}/4`));
  const wire = frames.map(f => Buffer.from(f.wifi.bytes, "hex"));
  const eapol = wire.map(f => {
    assert.equal(f.subarray(24, 32).toString("hex"), "aaaa03000000888e");
    const e = f.subarray(32);
    assert.equal(e.readUInt16BE(2), e.length - 4);
    assert.equal(e[4], 2);
    return e;
  });
  assert.deepEqual(wire.map(f => f[1]), [2, 1, 2, 1]); // From/To DS
  assert.deepEqual(eapol.map(f => f.readUInt16BE(5)), [0x008a, 0x010a, 0x13ca, 0x030a]);
  assert.deepEqual(eapol[0].subarray(17, 49), eapol[2].subarray(17, 49));
  assert.deepEqual(eapol.map(f => Number(f.readBigUInt64BE(9))), [1, 1, 2, 2]);
  const ptk = derivePtk(derivePmk("password", "IEEE"), frames[0].src, frames[1].src, eapol[0].subarray(17, 49), eapol[1].subarray(17, 49));
  for (const msg of eapol.slice(1)) {
    const zeroed = Buffer.from(msg); zeroed.fill(0, 81, 97);
    assert.deepEqual(msg.subarray(81, 97), createHmac("sha1", ptk.subarray(0, 16)).update(zeroed).digest().subarray(0, 16));
  }
});

test("a bad MIC is retried, times out and leaves the port closed to all data", () => {
  const {net, seen, state} = capture(network({secured: true, key: "mismatch"}));
  net.run(.5);
  assert.equal(state(), "handshake");
  net.run(3.5);
  assert.equal(state(), "failed (wrong key)");
  assert.deepEqual(seen.filter(e => e.frame.wifi?.message).map(e => e.frame.wifi.message), [1, 2, 1, 2, 1, 2, 1, 2]);
  const timeout = seen.find(e => e.frame.wifi?.reason === 15);
  assert.equal(timeout.frame.wifi.summary, "Deauthentication (reason 15)");
  assert.ok(timeout.frame.wifi.bytes.endsWith("0f00"));
  assert.equal(ping(net, "PC", "10.0.0.1").ok, false);
  assert.equal(ping(net, "Server", "10.0.0.2").ok, false);
  assert.ok(!seen.some(e => e.frame.wifi?.subtype === "Data"));
});

test("range is symmetric and movement drops carrier until the station scans again", () => {
  const spec = network({stationRange: 9});
  const {net, seen, state} = capture(spec);
  net.run(.3);
  assert.equal(state(), "not in range");
  assert.deepEqual(net.wireless.networks("PC"), []);
  const unheard = net.wireless.stations()[0];
  assert.deepEqual([unheard.channel, unheard.bssid, unheard.security], [null, null, null], "nothing is reported about a network that cannot be heard");
  net.wireless.setLayout({PC: {x: 8, y: 0}});
  net.run(.6);
  assert.equal(state(), "associated");
  net.wireless.setLayout({PC: {x: 100, y: 0}});
  assert.equal(net.node("PC").linkUp(net.node("PC").ifaces.Wlan0), false);
  net.run(.9);
  assert.equal(state(), "not in range");
  assert.ok(seen.some(e => e.frame.wifi?.summary === "Disassociation (reason 4)"));
});

test("channel change and radio shutdown drop associations and re-scan on recovery", () => {
  const spec = network();
  const {net, seen, state} = capture(spec);
  net.run(.3);
  const changed = structuredClone(spec);
  changed.nodes[0].wlan.channel = 48;
  assert.equal(applySpec(net, changed).ok, true);
  assert.equal(state(), "scanning");
  assert.ok(seen.some(e => e.frame.wifi?.reason === 3));
  net.run(.6);
  assert.equal(state(), "associated");
  assert.equal(net.wireless.stations()[0].channel, 48);
  const off = structuredClone(changed);
  off.nodes[0].shutdown = ["Wlan0"];
  assert.equal(applySpec(net, off).ok, true);
  net.run(.9);
  assert.equal(state(), "not in range");
  assert.equal(net.wireless.aps()[0].state, "down");
  assert.equal(applySpec(net, changed).ok, true);
  net.run(1.2);
  assert.equal(state(), "associated");
});

for (const vlan of [undefined, 20]) test(`DHCP crosses the AP bridge ${vlan ? "on VLAN 20" : "untagged"}`, () => {
  const {net, seen} = capture(network({secured: true, dhcp: true, vlan}));
  net.run(3);   // the server checks the address before it offers it, the client before it uses it
  const iface = net.node("PC").ifaces.Wlan0;
  assert.equal(iface.ip, "10.0.0.10");
  assert.equal(iface.dhcpLease.server, "10.0.0.1");
  const discover = seen.find(e => e.node === "AP" && e.frame.ip?.udp?.payload?.dhcp === "discover");
  assert.equal(discover.port, "Ethernet0");
  assert.equal(discover.frame.vlan, vlan);
  assert.ok(ping(net, "PC", "10.0.0.1").ok);
});

test("beacon, authentication and association bytes match the management frame layout", () => {
  const {net, seen} = capture(network());
  net.run(.16);
  const find = (name, transaction) => seen.find(e => e.frame.wifi?.subtype === name && e.frame.wifi.transaction === transaction)?.frame.wifi.bytes;
  const ap = "020000000002", station = "020000000003", broadcast = "ffffffffffff";
  const supportedRates = "010882848b960c121824", extendedRates = "32043048606c", ssid = "000449454545";
  assert.equal(find("Beacon"), "80000000" + broadcast + ap + ap + "0000" +
    "000000000000000064000100" + ssid + supportedRates + "030106050400010000" + extendedRates);
  assert.equal(find("Authentication", 1), "b0000000" + ap + station + ap + "f000000001000000");
  assert.equal(find("Authentication", 2), "b0000000" + station + ap + ap + "3000000002000000");
  assert.equal(find("Association Request"), "00000000" + ap + station + ap + "000101000a00" + ssid + supportedRates + extendedRates);
  assert.equal(find("Association Response"), "10000000" + station + ap + ap + "40000100000001c0" + supportedRates + extendedRates);
});

test("a hidden SSID can be joined by a directed probe but is absent from the network list", () => {
  const {net, seen, state} = capture(network({hidden: true}));
  net.run(.3);
  assert.equal(state(), "associated");
  assert.deepEqual(net.wireless.networks("PC"), []);
  assert.equal(seen.find(e => e.frame.wifi?.subtype === "Beacon").frame.wifi.ssid, "");
  assert.equal(seen.find(e => e.frame.wifi?.subtype === "Probe Response").frame.wifi.ssid, "IEEE");
});

test("wireless specs report invalid channels, keys, positions and cables", () => {
  const spec = network();
  const [ap, pc] = spec.nodes;
  Object.assign(ap.wlan, {channel: 13, security: {wpa2psk: "short"}, vlan: 4095});
  ap.pos = [1, "2"];
  pc.range = -1;
  spec.links.push(["AP:Wlan0", "PC:Wlan0"]);
  const {errors} = validateSpec(spec);
  for (const suffix of ["wlan.channel", "wlan.security", "wlan.vlan", "pos", "range", "links[1]"])
    assert.ok(errors.some(e => e.path.endsWith(suffix)), suffix);
});

const example = id => JSON.parse(readFileSync(new URL(`../../examples/${id}/spec.json`, import.meta.url), "utf8"));

test("a lightweight AP joins over UDP, loses its BSS after three missed echoes, and rejoins", () => {
  const spec = example("wlc-join");
  spec.nodes.find(n => n.model === "WLC").wlc = {wlans: {1: {ssid: "Guest", security: "open", vlan: 20}}};
  const {net, seen} = capture(spec);
  const ap = () => net.wireless.lightweightAps()[0];
  net.run(1);
  assert.equal(ap().state, "joined");
  assert.deepEqual(ap().wlans.map(w => [w.id, w.ssid, w.vlan]), [[1, "Guest", 20]]);
  const controlFrames = () => seen.flatMap(({frame}) => decodeApJoin(frame.ip?.udp?.payload?.apJoin)?.type ?? []);
  assert.deepEqual(controlFrames(), ["join", "join", "joined", "joined"]);
  net.setLink("WLC1:GigabitEthernet0", false);
  net.run(92);
  assert.equal(ap().state, "joined");
  net.run(94);
  assert.equal(ap().state, "lost");
  assert.equal(ap().wlans.length, 0);
  // Only the first echo request reaches the wire: the AP then finds the controller's address no longer answers ARP (neigh.js), forgets it,
  // and the two later requests wait for an answer that does not come. All three still count as missed (lost only after 92 s).
  assert.equal(controlFrames().filter(type => type === "echo").length, 1);
  assert.ok(net.trace.some(e => e.node === "LAP1" && e.event === "arp-failed" && e.detail.includes("10.55.0.2")));
  net.setLink("WLC1:GigabitEthernet0", true);
  net.run(100);
  assert.equal(ap().state, "joined");
  assert.equal(ap().wlans.length, 1);
});

test("Enterprise blocks rejected credentials and opens the link after EAP success and key installation", () => {
  const spec = example("wlc-enterprise");
  const {net, seen} = capture(spec);
  net.run(1);
  const station = name => net.wireless.stations().find(s => s.node === name);
  assert.equal(station("Alice").state, "associated");
  assert.equal(station("Bob").state, "credentials rejected");
  assert.equal(net.wireless.controllers()[0].wlans[0].clients.length, 1);
  assert.equal(ping(net, "Alice", "10.55.0.10").ok, true);
  assert.equal(ping(net, "Bob", "10.55.0.10").ok, false);
  const radiusFrames = seen.filter(e => e.node === "AAA" || e.node === "WLC1")
    .map(e => describeRadius(e.frame.ip?.udp?.payload?.radius)?.message).filter(Boolean);
  assert.deepEqual(radiusFrames, ["Access-Request", "Access-Request", "Access-Accept", "Access-Reject"]);
  assert.deepEqual(seen.filter(e => e.frame.wifi?.eap).map(e => e.frame.wifi.eap),
    ["Request Identity", "Request Identity", "Response Identity", "Response Identity", "Success", "Failure"]);
  const beacon = seen.find(e => e.frame.wifi?.subtype === "Beacon").frame.wifi.bytes;
  assert.ok(beacon.endsWith("30140100000fac040100000fac040100000fac010000"), "the RSN selects the 802.1X AKM");
  assert.equal(seen.filter(e => e.frame.wifi?.message).length, 4);

  const next = structuredClone(spec);
  next.nodes.find(n => n.model === "WLC").wlc.radius.secret = "wrong-shared-secret";
  assert.equal(applySpec(net, next).ok, true);
  net.run(net.time + 4);
  assert.equal(station("Alice").state, "radius unavailable");
  assert.equal(net.wireless.controllers()[0].wlans[0].clients.length, 0);
  assert.equal(ping(net, "Alice", "10.55.0.10").ok, false);
});

test("a manual renew during association does not stop automatic DHCP retries", async () => {
  const {dhcp} = await import("../src/dhcp.js");
  const spec = network({secured: true, dhcp: true});
  const services = spec.nodes[2].services;
  delete spec.nodes[2].services;
  const net = loadSpec(spec);
  net.run(.001);
  assert.equal(dhcp(net, "PC").ok, false);
  const ready = structuredClone(spec);
  ready.nodes[2].services = services;
  assert.ok(applySpec(net, ready).ok);
  net.run(35);
  assert.equal(net.node("PC").ifaces.Wlan0.ip, "10.0.0.10");
});
