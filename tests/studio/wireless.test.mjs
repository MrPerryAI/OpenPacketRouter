import assert from "node:assert/strict";
import test from "node:test";
import {createHash, createHmac} from "node:crypto";
import {readFileSync} from "node:fs";
import {Live} from "../../studio/src/live/project.js";
import {autoLayout} from "../../studio/src/layout.js";
import {radioLayout, stationLabel} from "../../studio/src/wireless.js";
import {decodeStep} from "../../studio/src/pdu.js";
import {md5, md5Hmac, pmk, wrapKey} from "../../studio/src/wireless-crypto.js";

const spec = JSON.parse(readFileSync(new URL("../../examples/wifi-wpa2/spec.json", import.meta.url), "utf8"));

test("the live WPA2 lab records 802.11, decodes the handshake, and uses map positions", () => {
  const live = new Live({manual: true});
  const layout = autoLayout(spec);
  const net = live.build(spec, [], new Set(), {layout: radioLayout(layout)});
  live.advance(3.5);
  assert.equal(net.node("Laptop").ifaces.Wlan0.ip, "10.20.0.100");
  assert.equal(stationLabel(net.wireless.stations().find(s => s.node === "Guest").state), "Wrong passphrase");
  const key = live.sim.steps.find(st => st.desc === "EAPOL-Key 2/4");
  assert.equal(key.kind, "802.11");
  assert.equal(decodeStep(key, spec)[1].title, "Layer 2 · 802.11");
  assert.ok(live.sim.steps.some(st => st.desc === "Deauthentication (reason 15)"));
  live.setLayout(radioLayout({...layout, Laptop: {x: 0, y: 0}}));
  live.advance(.2);
  assert.equal(stationLabel(net.wireless.stations()[0].state), "Out of range");
  live.stop();
});

test("the browser crypto port matches the WPA2 PBKDF2 and RFC 3394 key wrap vectors", () => {
  assert.equal(Buffer.from(pmk("password", "IEEE")).toString("hex"), "f42c6fc52df0ebef9ebb4b90b38a5f902e83fe1b135a70e23aed762e9710a12e");
  const key = Buffer.from("000102030405060708090a0b0c0d0e0f", "hex");
  const data = Buffer.from("00112233445566778899aabbccddeeff", "hex");
  assert.equal(Buffer.from(wrapKey(key, data)).toString("hex"), "1fa68b0a8112b447aef34bd8fb5a7b829d3e862371d2cfe5");
});

test("browser RADIUS digests match Node across block boundaries", () => {
  const key = Buffer.alloc(70, "R");
  for (const size of [0, 16, 55, 56, 64, 107, 253]) {
    const data = Buffer.alloc(size, "W");
    assert.deepEqual(Buffer.from(md5(data)), createHash("md5").update(data).digest());
    assert.deepEqual(Buffer.from(md5Hmac(key, data)), createHmac("md5", key).update(data).digest());
  }
});
