// Nothing from inside ESP or an encrypted IKE message can be read in what Studio records and shows.
import test from "node:test";
import assert from "node:assert/strict";
import {Live} from "../../studio/src/live/project.js";
import {cloneFrame, describeFrame} from "../../studio/src/sim.js";
import {decodeStep} from "../../studio/src/pdu.js";
import {processing} from "../../engine/src/layers.js";
import {wireReplacer} from "../../engine/src/ipsec.js";
import {loadDefs, answerLines, startSpec} from "../../tools/ccna-labs/lib.mjs";
import {engineBackend} from "../../cli/src/backends/engine.js";
import {createSession} from "../../cli/src/index.js";

const def = (await loadDefs()).find(d => d.id === "ensa-15-ipsec-vpn");
/** The finished lab, built with IKEv1 or IKEv2 commands, as a project file. */
function answered(change = x => x) {
  const backend = engineBackend(startSpec(def));
  for (const [device, text] of Object.entries(def.answer)) {
    const s = createSession(backend, device);
    for (const line of ["enable", "configure terminal", ...answerLines(text), "end"]) s.exec(line);
  }
  return change(backend.spec());
}
const eth = ip => ({type: "ipv4", src: "02:00:00:00:00:01", dst: "02:00:00:00:00:02", ip});
const inner = {src: "10.77.0.10", dst: "10.88.0.10", ttl: 63, proto: "icmp", icmp: {type: 8, code: 0, id: 4242, seq: 1}};
const esp = {src: "203.0.113.1", dst: "198.51.100.1", ttl: 64, proto: "esp", esp: {spi: 0x1001, seq: 3, mode: "tunnel", block: 16, iv: 16, icv: 12, inner}};
const secretIke = {version: 2, exchange: "auth", message: 2, reply: true, ispi: 7, rspi: 8, encrypted: true, notify: "AUTHENTICATION_FAILED", auth: "0badc0de", spi: 99, transform: {encryption: "aes"}, proxy: {src: "10.77.0.0/24"}, reason: "secret reason", spis: [99]};
const ikeFrame = eth({src: "203.0.113.1", dst: "198.51.100.1", ttl: 64, proto: "udp", udp: {sport: 500, dport: 500, size: 108, payload: {ike: secretIke}}});
const HIDDEN = /10\.77|10\.88|4242|0badc0de|secret reason|AUTHENTICATION_FAILED|transform|proxy|echo/i;
const view = f => {
  const c = cloneFrame(f), st = {frame: c, from: "R1", fromIf: "eth1", to: "ISP", toIf: "eth0", link: 0, t: 0, arrive: 0.001};
  return JSON.stringify([c, describeFrame(f), describeFrame(c), decodeStep(st, {links: [["R1:eth1", "ISP:eth0"]]}), processing(c, {fromKind: "router", toKind: "router", from: "R1", to: "ISP"})]);
};

test("a copied frame keeps only the outside of ESP, also inside another packet", () => {
  for (const f of [eth(esp), eth({src: "1.1.1.1", dst: "2.2.2.2", ttl: 64, proto: "gre", gre: {protocol: 0x0800, inner: esp}})]) { assert.equal(HIDDEN.exec(view(f))?.[0], undefined); }
  assert.deepEqual(cloneFrame(eth(esp)).ip.esp, {spi: 0x1001, seq: 3, encryptedBytes: 64, integrityBytes: 12});
  assert.match(view(eth(esp)), /64 bytes, including the IV/);
});

test("an encrypted IKE message keeps only its header", () => {
  assert.doesNotMatch(view(ikeFrame), HIDDEN);
  assert.match(describeFrame(ikeFrame), /^IKEv2 IKE_AUTH response: 203\.0\.113\.1 → 198\.51\.100\.1/);
});

for (const [name, change] of [["IKEv1", s => s]]) test(`${name}: nothing recorded on the cables between the routers shows what is inside`, () => {
  const spec = answered(change), live = new Live({manual: true});
  live.build(spec, [], new Set(), {warm: true});
  for (let i = 0; i < 2; i++) { live.inject({do: "ping", src: "HPC", dst: "10.15.2.10"}); live.advance(10); }
  const wan = live.steps.filter(s => s.kind === "esp" || s.kind === "ike");
  assert.ok(wan.some(s => s.kind === "esp") && wan.some(s => s.kind === "ike"));
  for (const s of wan) {
    const shown = JSON.stringify([s.frame, s.desc, s.kind === "esp" ? s.notes : null]);
    assert.doesNotMatch(shown, /10\.15\.[12]\.|"auth"|"inner"|"transform"|"proxy"/, s.desc);
    if (s.frame.ip.udp?.payload.ike.encrypted) assert.doesNotMatch(JSON.stringify(s.notes), /10\.15\.[12]\./, s.desc);
  }
  const ike = wan.filter(s => s.kind === "ike");
  assert.ok(ike.some(s => s.frame.ip.udp.payload.ike.proposals), "the offers that travel in the clear are still shown");
});

test("the NAT limitation is troubleshooting advice about intermediate devices", () => {
  assert.doesNotMatch(def.scenario, /does not support NAT/);
  assert.match(def.troubleshooting.join(" "), /NAT on a device .*between the two VPN routers/);
});
