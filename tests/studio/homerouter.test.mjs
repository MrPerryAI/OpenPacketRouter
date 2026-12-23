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

import {addLink, removeNode, renameNode} from "../../studio/src/editor.js";
import {homePortLabel, isInternalLink, homeRouterOfPart} from "../../studio/src/homeRouter.js";

test("cables to a home router use Internet and LAN1 to LAN4, and its parts are one device", () => {
  let s = spec();
  s.nodes.push({name: "PC1", kind: "host", model: "PC"}, {name: "ISP", kind: "server", model: "SERVER"});
  s = addLink(s, "PC1", "WRT1");                    // Auto: the first free LAN socket
  s = addLink(s, "ISP", "WRT1", undefined, "Internet");
  assert.deepEqual(s.links.slice(-2), [["PC1:FastEthernet0", "WRT1-LAN:FastEthernet0/1"], ["ISP:GigabitEthernet0", "WRT1:GigabitEthernet0/0"]]);
  assert.equal(homePortLabel(s, "WRT1-LAN", "FastEthernet0/1"), "LAN1");
  assert.equal(homePortLabel(s, "WRT1", "GigabitEthernet0/0"), "Internet");
  assert.equal(isInternalLink(s, s.links[0]), true);
  assert.equal(isInternalLink(s, s.links.at(-1)), false);
  assert.equal(homeRouterOfPart(s, "WRT1-AP"), "WRT1");
  assert.equal(removeNode(s, "WRT1").spec.nodes.map(n => n.name).join(), "PC1,ISP");
});

test("renaming a home router renames the whole box, and its cables and actions follow", () => {
  const before = spec(); before.nodes.push({name: "PC", kind: "host", ifaces: {eth0: "dhcp"}}); before.links.push(["PC:eth0", "WRT1-LAN:FastEthernet0/1"]);
  const {spec: s, actions} = renameNode(before, "WRT1", "Attic", [{at: 1, do: "ping", src: "PC", dst: "WRT1"}]);
  assert.equal(validateSpec(s).ok, true, JSON.stringify(validateSpec(s).errors));
  assert.deepEqual(s.nodes.map(n => n.name), ["Attic", "Attic-LAN", "Attic-AP", "PC"]);
  assert.ok(isHomeRouter(s, "Attic")); assert.equal(s.nodes[2].about, "Home router: radio of Attic.");
  assert.ok(!JSON.stringify(s.links).includes("WRT1")); assert.equal(actions[0].dst, "Attic");
  assert.equal(s.nodes[2].wlan.ssid, "WRT1", "the network name stays, so clients stay connected");
  assert.equal(before.nodes[1].name, "WRT1-LAN", "the project before the edit is untouched");
  before.nodes.push({name: "Loft-AP", kind: "host"}); assert.throws(() => renameNode(before, "WRT1", "Loft"), /already a device named Loft-AP/);
});
