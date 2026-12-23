// A tunnel recovers when one end forgets the security associations the other still holds: cleared, reloaded, or cut off.
import test from "node:test";
import assert from "node:assert/strict";
import {Network, ping, validateSpec} from "../src/index.js";

const KEY = "Sekret-7b-key";
const wan = {R1: "203.0.113.1", R2: "198.51.100.1"};
function spec(version, extra = {}) {
  const site = (r, o, port, lan, far) => ({
    crypto: {transformSets: {TS: {encryption: "aes", integrity: "sha"}}, bind: {[port]: "VPN"},
      maps: {VPN: {"10": {peer: wan[o], transformSet: "TS", acl: "VPN", ...(version === 2 ? {ikev2Profile: "P"} : {})}}},
      ...(version === 2 ? {ikev2: {keyrings: {K: {far: {address: wan[o], key: KEY}}}, profiles: {P: {remote: wan[o], keyring: "K", authLocal: true, authRemote: true, ...(extra[r]?.dpd ? {dpd: extra[r].dpd} : {})}}}}
        : {isakmp: {policies: {"10": {encryption: "aes", hash: "sha", authentication: "pre-share", group: 14}}, keys: {[wan[o]]: KEY}, ...(extra[r]?.keepalive ? {keepalive: extra[r].keepalive} : {})}})},
    acl: {lists: {VPN: [{action: "permit", src: lan, dst: far}]}, bind: {}},
  });
  return {version: 1, nodes: [
    {name: "H1", kind: "host", ifaces: {eth0: "10.1.0.10/24"}, gw: "10.1.0.1"},
    {name: "R1", kind: "router", ifaces: {eth0: "10.1.0.1/24", eth1: "203.0.113.1/30"}, routes: [["0.0.0.0/0", "203.0.113.2"]], ...site("R1", "R2", "eth1", "10.1.0.0/24", "10.2.0.0/24")},
    {name: "ISP", kind: "router", ifaces: {eth0: "203.0.113.2/30", eth1: "198.51.100.2/30"}},
    {name: "R2", kind: "router", ifaces: {eth0: "198.51.100.1/30", eth1: "10.2.0.1/24"}, routes: [["0.0.0.0/0", "198.51.100.2"]], ...site("R2", "R1", "eth0", "10.2.0.0/24", "10.1.0.0/24")},
    {name: "H2", kind: "host", ifaces: {eth0: "10.2.0.10/24"}, gw: "10.2.0.1"},
  ], links: [["H1:eth0", "R1:eth0"], ["R1:eth1", "ISP:eth0"], ["ISP:eth1", "R2:eth0"], ["R2:eth1", "H2:eth0"]]};
}
const later = (net, s) => net.run(net.time + s);
const fromH1 = net => ping(net, "H1", "10.2.0.10"), fromH2 = net => ping(net, "H2", "10.1.0.10");
function up(version, extra) {
  const s = spec(version, extra), v = validateSpec(s);
  assert.ok(v.ok, JSON.stringify(v.errors));
  const net = Network.fromSpec(s); net._start(); later(net, 1);
  fromH1(net); later(net, 2);
  assert.equal(fromH1(net).ok, true, "the tunnel is up to begin with");
  return net;
}
const ipsec = (net, r) => net.node(r).ipsec;
const clearIke = (net, r, v) => { ipsec(net, r).clearIke(v); later(net, 2); };
const clearSa = (net, r) => { ipsec(net, r).clearSas(); later(net, 2); };
/** What losing power does to the negotiated state. */
const forget = (net, r) => { ipsec(net, r).ike = []; ipsec(net, r).sas = []; };
/** A ping every 5 seconds: true as soon as one is answered. */
const recovers = (net, go, tries = 20) => { for (let i = 0; i < tries; i++) { if (go(net).ok) return true; later(net, 5); } return false; };
const ikeSas = (net, r, v) => v === 2 ? ipsec(net, r).ikev2Sas() : ipsec(net, r).isakmpSas();

for (const version of [1, 2]) {
  const name = `IKEv${version}`;

  test(`${name}: clearing the IKE association tells the peer`, () => {
    const net = up(version);
    clearIke(net, "R1", version);
    assert.deepEqual(ikeSas(net, "R2", version), []);
    assert.equal(ipsec(net, "R2").sas.length, version === 2 ? 0 : 1, "IKEv2 takes its child associations with it; IKEv1 keeps phase 2");
  });

  test(`${name}: the peer reloads and this side's IPsec association is cleared`, () => {
    const net = up(version);
    forget(net, "R2"); clearSa(net, "R1");
    assert.ok(recovers(net, fromH1), "traffic brings it back");
  });

  test(`${name}: IKE cleared on one side, IPsec on the other, and the other side sends`, () => {
    const net = up(version);
    clearIke(net, "R1", version); clearSa(net, "R2");
    assert.ok(recovers(net, fromH2));
  });

  test(`${name}: IKE cleared on the far side, IPsec on this one`, () => {
    const net = up(version);
    clearIke(net, "R2", version); clearSa(net, "R1");
    assert.ok(recovers(net, fromH1, 3));
  });

  test(`${name}: the peer was cut off while this side was cleared`, () => {
    const net = up(version);
    net.setLink("R2:eth0", false); later(net, 2);
    clearIke(net, "R1", version); clearSa(net, "R1");
    net.setLink("R2:eth0", true); later(net, 5);
    assert.ok(recovers(net, fromH1));
    assert.ok(recovers(net, fromH2, 2));
  });

  test(`${name}: an unanswered quick mode or CREATE_CHILD_SA is sent again and then gives the IKE association up`, () => {
    const net = up(version), seen = [];
    forget(net, "R2"); clearSa(net, "R1");
    net.taps.add((n, i, f) => { const m = f.ip?.udp?.payload?.ike; if (n.name === "R1" && m && m.exchange === (version === 2 ? "child" : "quick")) seen.push(net.time); });
    fromH1(net); later(net, 60);
    assert.equal(seen.length, 4, "once and three retransmissions");
    assert.deepEqual(ikeSas(net, "R1", version), []);
  });

  const dpd = version === 1 ? {keepalive: {seconds: 10, retry: 2}} : {dpd: {interval: 10, retry: 2, mode: "on-demand"}};

  test(`${name}: with dead peer detection, traffic alone brings the tunnel back after the peer reloads`, () => {
    const net = up(version, {R1: dpd});
    forget(net, "R2"); later(net, 15);
    assert.ok(recovers(net, fromH1));
  });

  test(`${name}: without it the old association stays, as nothing tells this side`, () => {
    const net = up(version);
    forget(net, "R2"); later(net, 15);
    assert.equal(recovers(net, fromH1, 5), false);
    assert.equal(ipsec(net, "R1").sas.length, 1);
  });

  test(`${name}: periodic detection notices without any traffic`, () => {
    const periodic = version === 1 ? {keepalive: {seconds: 10, retry: 2, periodic: true}} : {dpd: {interval: 10, retry: 2, mode: "periodic"}};
    const net = up(version, {R1: periodic});
    later(net, 40);
    assert.equal(ipsec(net, "R1").sas.length, 1, "an answering peer is left alone");
    forget(net, "R2"); later(net, 60);
    assert.deepEqual([ipsec(net, "R1").sas.length, ikeSas(net, "R1", version).length], [0, 0]);
  });

  test(`${name}: the association is replaced before its lifetime ends and no packet is lost`, () => {
    const net = up(version), first = ipsec(net, "R1").sas.at(-1).spiOut;
    later(net, 3500);
    for (let i = 0; i < 40; i++) { assert.equal(fromH1(net).ok, true, `t=${net.time.toFixed(0)}`); later(net, 5); }
    assert.notEqual(ipsec(net, "R1").sas.at(-1).spiOut, first);
  });
}

test("an unused association is left to expire", () => {
  const net = up(1);
  later(net, 8000);
  assert.equal(ipsec(net, "R1").ipsecSas()[0].sas.length, 0);
});

test("the keepalive settings are checked", () => {
  assert.equal(validateSpec(spec(1, {R1: {keepalive: {seconds: 5}}})).ok, false);
  assert.equal(validateSpec(spec(2, {R1: {dpd: {interval: 10, retry: 2, mode: "sometimes"}}})).ok, false);
});

test("quick mode recovers a lost third message and stops repeating", () => {
  const net = Network.fromSpec(spec(1));
  net._start(); later(net, 1);
  const r = net.node("R1"), send = r.sendIp.bind(r);
  let replies = 0;
  r.sendIp = p => {
    const m = p.udp?.payload?.ike;
    if (m?.exchange === "quick" && m.message === 3 && ++replies === 1) return;
    return send(p);
  };
  fromH1(net); later(net, 45);
  assert.equal(replies, 2);
  assert.equal(fromH1(net).ok, true);
});
test("quick mode recovers four lost third messages with only the initiator sending", () => {
  const net = Network.fromSpec(spec(1));
  net._start(); later(net, 1);
  const r = net.node("R1"), send = r.sendIp.bind(r);
  let replies = 0;
  r.sendIp = p => {
    const m = p.udp?.payload?.ike;
    if (m?.exchange === "quick" && m.message === 3 && ++replies <= 4) return;
    return send(p);
  };
  fromH1(net); later(net, 45);
  assert.equal(replies, 4);
  fromH1(net); later(net, 15);
  assert.equal(fromH1(net).ok, true);
});
