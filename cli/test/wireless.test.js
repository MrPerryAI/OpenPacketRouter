import assert from "node:assert/strict";
import test from "node:test";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

test("configure WPA2, inspect the AP and stations, and change channels", () => {
  const backend = engineBackend({nodes: [{name: "AP", kind: "host", model: "AP"}, {name: "PC", kind: "host", model: "WLAPTOP"}], links: []});
  const ap = createSession(backend, "AP", {mode: "config"});
  const pc = createSession(backend, "PC", {mode: "config"});
  const set = (session, ...lines) => lines.forEach(line => assert.equal(session.exec(line).output, "", line));
  const show = (session, line) => JSON.parse(session.exec(`do ${line} | json`).output);

  set(ap, 'wlan ssid "Room | A"', "wlan channel 44", 'wlan security wpa2-psk "correct key"', "wlan vlan 20", "wlan range 50", "wireless position 4 8");
  set(pc, 'wifi ssid "Room | A" psk "wrong key"');
  assert.equal(show(pc, "show wifi").state, "failed (wrong key)");
  assert.deepEqual(show(ap, "show wlan clients"), []);
  set(pc, 'wifi ssid "Room | A" psk "correct key"');
  assert.equal(show(pc, "show wifi").state, "associated");
  assert.deepEqual(show(ap, "show wlan clients").map(r => r.node), ["PC"]);
  assert.equal(show(ap, "show wlan").vlan, 20);
  assert.equal(show(ap, "show wlan").security, "WPA2-PSK");
  assert.match(ap.exec("wlan channel 12").output, /Choose a channel/);
  assert.match(ap.exec("wlan security wpa2-psk short").output, /8 to 63/);
  set(ap, "wlan channel 6", "wlan security open", "no wlan vlan");
  assert.equal(show(pc, "show wifi").channel, 6);
  assert.equal(show(pc, "show wifi").security, "open");
});
