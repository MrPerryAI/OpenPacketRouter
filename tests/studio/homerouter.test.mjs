import test from "node:test";
import assert from "node:assert/strict";
import {newHomeRouter, readSetup, applySetup, isHomeRouter} from "../../studio/src/homeRouter.js";
import {validateSpec} from "../../engine/src/spec.js";

const spec = () => ({version: 1, name: "t", ...newHomeRouter("WRT1")});

test("a new home router is a valid spec with factory settings", () => {
  const s = spec();
  assert.equal(validateSpec(s).ok, true, JSON.stringify(validateSpec(s).errors));
  assert.equal(isHomeRouter(s, "WRT1"), true);
  assert.deepEqual(readSetup(s, "WRT1"), {wanType: "dhcp", wanAddress: "", wanGateway: "", lanAddress: "192.168.0.1/24", dhcp: true,
    dhcpFirst: "192.168.0.100", dhcpLast: "192.168.0.199", lease: 86400, ssid: "WRT1", channel: 6, security: "open", passphrase: ""});
});

test("applying the settings page changes router, DHCP, NAT and radio together", () => {
  const s = applySetup(spec(), "WRT1", {...readSetup(spec(), "WRT1"), lanAddress: "10.5.5.1/24", dhcpFirst: "10.5.5.50", dhcpLast: "10.5.5.80",
    ssid: "Flat 2", security: "wpa2", passphrase: "flat-two-wifi", wanType: "static", wanAddress: "203.0.113.2/24", wanGateway: "203.0.113.1"});
  assert.equal(validateSpec(s).ok, true, JSON.stringify(validateSpec(s).errors));
  const r = s.nodes[0];
  assert.equal(r.ifaces["GigabitEthernet0/1"], "10.5.5.1/24");
  assert.equal(r.services.dhcp.router, "10.5.5.1");
  assert.equal(r.nat.overload.src, "10.5.5.0/24");
  assert.equal(r.gw, "203.0.113.1");
  assert.deepEqual(s.nodes[2].wlan, {ssid: "Flat 2", channel: 6, security: {wpa2psk: "flat-two-wifi"}});
  assert.equal(applySetup(s, "WRT1", {...readSetup(s, "WRT1"), dhcp: false}).nodes[0].services, undefined);
});
