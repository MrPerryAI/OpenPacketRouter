import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {blankDevice} from "./helpers.js";
import {linuxCommands} from "../src/backends/linux.js";
import {uciCommands, uciNotRendered} from "../src/backends/openwrt.js";

const G = "239.1.1.1";
const host = (name, ip, extra = {}) => ({name, kind: "host", ifaces: {eth0: `${ip}/24`}, ...extra});
const lab = () => ({version: 1, nodes: [host("A", "10.0.0.1"), host("B", "10.0.0.2"), host("C", "10.0.0.3"), {name: "S", kind: "switch"}, {name: "Q", kind: "switch"}],
  links: [["A:eth0", "S:p1"], ["B:eth0", "S:p2"], ["C:eth0", "S:p3"], ["S:p4", "Q:p1"]]});
const open = (spec = lab()) => {
  const b = engineBackend(spec), sessions = {};
  const on = (dev, ...lines) => { const s = sessions[dev] ||= createSession(b, dev, {mode: "priv"}); return lines.map(l => s.exec(l).output).join("\n"); };
  const node = name => b.spec().nodes.find(n => n.name === name);
  return {b, on, node};
};
const config = (l, dev, ...lines) => { const out = l.on(dev, "configure terminal", ...lines, "end"); assert.ok(!out.includes("%"), out); return out; };
const running = (l, dev) => l.on(dev, "show running-config");
/** Replaying the running configuration on a blank copy gives the same node. */
function pasteBack(l, dev) {
  const text = running(l, dev), b = engineBackend(blankDevice(l.b.spec(), dev)), s = createSession(b, dev, {mode: "config"});
  for (const line of text.split("\n")) if (!/^\s*(!|end$)/.test(line)) assert.ok(!s.exec(line.trim()).output.startsWith("%"), line);
  assert.deepEqual(b.spec().nodes.find(n => n.name === dev), l.node(dev));
}

test("igmp: the switch commands write the settings and paste back", () => {
  const l = open();
  config(l, "S", "ip igmp snooping", "no ip igmp snooping vlan 20,30", "ip igmp snooping vlan 30", "ip igmp snooping querier", "ip igmp snooping querier query-interval 60",
    "ip igmp snooping querier max-response-time 5", "ip igmp snooping querier timer expiry 150", "ip igmp snooping querier startup-query count 3",
    "ip igmp snooping querier startup-query interval 8", "ip igmp snooping last-member-query-count 3", "ip igmp snooping last-member-query-interval 500", "ip igmp snooping membership-interval 200");
  assert.deepEqual(l.node("S").igmp, {querier: true, vlansOff: [20], queryInterval: 60, queryResponseInterval: 5, querierInterval: 150, startupQueryCount: 3,
    startupQueryInterval: 8, lastMemberCount: 3, lastMemberInterval: 0.5, membershipInterval: 200});
  assert.match(running(l, "S"), /^ip igmp snooping\nno ip igmp snooping vlan 20\nip igmp snooping querier\nip igmp snooping querier query-interval 60\n/m);
  pasteBack(l, "S");
  config(l, "S", "no ip igmp snooping querier query-interval", "no ip igmp snooping querier max-response-time", "no ip igmp snooping querier timer expiry",
    "no ip igmp snooping querier startup-query count", "no ip igmp snooping querier startup-query interval", "no ip igmp snooping last-member-query-count",
    "no ip igmp snooping last-member-query-interval", "no ip igmp snooping membership-interval", "no ip igmp snooping querier", "ip igmp snooping vlan 20");
  assert.deepEqual(l.node("S").igmp, {});
  config(l, "S", "no ip igmp snooping");
  assert.equal(l.node("S").igmp, undefined);
  assert.doesNotMatch(running(l, "S"), /igmp/);
});

test("igmp: settings typed while snooping is off are kept and say they wait", () => {
  const l = open();
  assert.match(config(l, "S", "ip igmp snooping querier"), /ip igmp snooping/);
  assert.deepEqual(l.node("S").igmp, {off: true, querier: true});
  pasteBack(l, "S");
  config(l, "S", "ip igmp snooping");
  assert.deepEqual(l.node("S").igmp, {querier: true});
  config(l, "S", "no ip igmp snooping");
  assert.deepEqual(l.node("S").igmp, {off: true, querier: true});
});

test("igmp: join, send, leave and the show commands, on the running network", () => {
  const l = open();
  assert.match(l.on("S", "show ip igmp snooping"), /off on this switch/);
  assert.match(l.on("S", "show ip igmp snooping groups"), /off on this switch/);
  config(l, "S", "ip igmp snooping");
  assert.match(l.on("S", "show ip igmp snooping querier"), /no querier/i);
  assert.match(l.on("S", "show ip igmp snooping"), /flooded/);
  config(l, "Q", "ip igmp snooping", "ip igmp snooping querier");
  assert.equal(l.on("B", `multicast join ${G}`), "");
  assert.deepEqual(l.node("B").services.multicast, [G]);
  l.on("B", "wait 15");
  assert.match(l.on("S", "show ip igmp snooping groups"), /1\s+239\.1\.1\.1\s+p2/);
  assert.match(l.on("S", "show ip igmp snooping mrouter"), /1\s+p4/);
  assert.match(l.on("S", "show ip igmp snooping querier"), /1\s+.*p4/);
  assert.match(l.on("Q", "show ip igmp snooping querier"), /this switch/);
  assert.match(l.on("A", `multicast send ${G} count 3`), /Sent 3 datagrams/);
  assert.match(l.on("B", "show multicast"), /239\.1\.1\.1\s+eth0\s+3/);
  assert.match(l.on("C", "show multicast"), /no group/i);
  pasteBack(l, "B");
  assert.equal(l.on("B", `no multicast join ${G}`), "");
  assert.equal(l.node("B").services?.multicast, undefined);
  l.on("B", "wait 5");
  assert.doesNotMatch(l.on("S", "show ip igmp snooping groups"), /239\.1\.1\.1/);
});

test("igmp: wrong input is answered in plain words", () => {
  const l = open();
  assert.match(l.on("B", "multicast join 10.0.0.9"), /% .*not a multicast group/);
  assert.match(l.on("B", "multicast join 224.0.0.5"), /% .*reserved/);
  assert.match(l.on("B", `no multicast join ${G}`), /% .*not a member/);
  assert.match(l.on("A", "multicast send 10.0.0.2"), /% .*not a multicast group/);
  assert.match(l.on("B", "multicast leave 239.9.9.9"), /% .*not a member/);
});

test("igmp: each VLAN is shown on its own", () => {
  const l = open();
  config(l, "S", "ip igmp snooping", "no ip igmp snooping vlan 20", "interface p1", "switchport access vlan 20", "exit", "interface p2", "switchport access vlan 10");
  const out = l.on("S", "show ip igmp snooping");
  assert.match(out, /VLAN 10/);
  assert.match(out, /VLAN 20.*off/);
});

test("igmp: a steady stream to a group reaches its members", () => {
  const l = open();
  l.on("B", `multicast join ${G}`);
  assert.equal(l.on("A", `traffic ${G} rate 80kbit`), "");
  l.on("A", "wait 5");
  assert.match(l.on("B", "show multicast"), /239\.1\.1\.1\s+eth0\s+[1-9]/);
});

test("igmp: help", () => {
  const l = open();
  const s = createSession(l.b, "S", {mode: "config"});
  assert.match(s.exec("ip igmp snooping ?").output, /querier/);
});

const exported = (spec, dev, opts = {}) => { const b = engineBackend(spec); return linuxCommands(b.getConfig(dev), {kind: b.kind(dev), ports: b.ports(dev), ...opts}); };
const swSpec = (igmp, extra = {}) => ({version: 1, nodes: [host("A", "10.0.0.1"), host("B", "10.0.0.2"), {name: "S", kind: "switch", ...(igmp ? {igmp} : {}), ...extra}], links: [["A:eth0", "S:p1"], ["B:eth0", "S:p2"]]});

test("igmp: the Linux export sets the bridge's multicast settings, and leaves a switch without them as before", () => {
  assert.ok(!exported(swSpec(), "S").join("\n").includes("mcast_"));
  assert.ok(!exported(swSpec({off: true, querier: true}), "S").join("\n").includes("mcast_"));
  const plain = exported(swSpec({querier: true}), "S");
  assert.ok(plain.includes("ip link add br0 type bridge stp_state 0 mcast_snooping 1 mcast_querier 1"), plain.join("\n"));
  assert.ok(plain.lastIndexOf("ip link set br0 up") > plain.indexOf("ip link set p2 master br0"), "a querier starts once its ports are in");
  const timed = exported(swSpec({querier: true, queryInterval: 60}), "S").join("\n");
  assert.match(timed, /mcast_query_interval 6000 .*mcast_membership_interval 13000 .*mcast_querier_interval 12500 .*mcast_startup_query_interval 1500/);
});

test("igmp: the Linux export is per VLAN on a switch with VLANs", () => {
  const out = exported(swSpec({querier: true, vlansOff: [20]}, {vlans: {p1: {access: 10}, p2: {access: 20}}}), "S");
  assert.ok(out.includes("ip link add br0 type bridge stp_state 0 vlan_filtering 1 mcast_snooping 1 mcast_vlan_snooping 1"), out.join("\n"));
  assert.ok(out.includes("bridge vlan global set dev br0 vid 10 mcast_snooping 1 mcast_querier 1"), out.join("\n"));
  assert.ok(out.includes("bridge vlan global set dev br0 vid 20 mcast_snooping 0"), out.join("\n"));
});

test("igmp: a PC's groups are joined in the Linux export", () => {
  const out = exported({version: 1, nodes: [host("A", "10.0.0.1", {services: {multicast: [G]}})], links: []}, "A", {ports: ["eth0"]});
  assert.ok(out.includes(`ip addr add ${G}/32 dev eth0 autojoin`), out.join("\n"));
});

test("igmp: OpenWrt gets snooping and the querier, and is told what is left out", () => {
  const b = engineBackend(swSpec({querier: true, queryInterval: 60, vlansOff: [20]}));
  const opts = {kind: "switch", ports: b.ports("S")}, out = uciCommands(b.getConfig("S"), opts).join("\n");
  assert.match(out, /network\.br0\.igmp_snooping='1'/);
  assert.match(out, /network\.br0\.multicast_querier='1'/);
  const left = uciNotRendered(b.getConfig("S"), opts).map(x => x.what).join(", ");
  assert.match(left, /IGMP snooping turned off for single VLANs/);
  assert.match(left, /IGMP querier and membership timers/);
  const plain = engineBackend(swSpec());
  assert.doesNotMatch(uciCommands(plain.getConfig("S"), opts).join("\n"), /igmp|br0/);
});

const reload = (l, dev) => { let out = l.on(dev, "reload"); if (/modified/.test(out)) out = l.on(dev, "no"); l.on(dev, ""); };

test("igmp: settings are saved with write and come back after reload; unsaved ones do not", () => {
  const l = open();
  config(l, "S", "ip igmp snooping", "ip igmp snooping querier");
  l.on("S", "write memory");
  const saved = structuredClone(l.node("S").igmp);
  config(l, "S", "ip igmp snooping querier query-interval 30");
  reload(l, "S");
  assert.deepEqual(l.node("S").igmp, saved);
  assert.match(l.on("S", "show ip igmp snooping querier"), /this switch/);
});

test("igmp: turning snooping on and off does not restart the switch", () => {
  const l = open(), macs = () => l.on("S", "show mac address-table");
  l.on("A", "ping 10.0.0.2");
  const before = macs();
  assert.match(before, /p1/);
  config(l, "S", "ip igmp snooping", "ip igmp snooping querier");
  assert.equal(macs(), before);
  l.on("B", `multicast join ${G}`);
  l.on("A", `multicast send ${G} count 2`);
  l.on("C", "wait 1");
  config(l, "S", "no ip igmp snooping");
  assert.match(macs(), /p1/);
  assert.match(l.on("S", "show ip igmp snooping"), /off on this switch/);
  l.on("A", `multicast send ${G} count 2`);
  assert.match(l.on("B", "show multicast"), /239\.1\.1\.1\s+eth0\s+4/);
});

test("igmp: VLANs turned off are written as ranges", () => {
  const l = open();
  config(l, "S", "ip igmp snooping", "no ip igmp snooping vlan 1-4094");
  assert.match(running(l, "S"), /^no ip igmp snooping vlan 1-4094$/m);
  config(l, "S", "ip igmp snooping vlan 5,7-4094");
  assert.match(running(l, "S"), /^no ip igmp snooping vlan 1-4,6$/m);
  pasteBack(l, "S");
});

test("igmp: a trunk between switches does not list every VLAN", () => {
  const l = open();
  config(l, "S", "ip igmp snooping", "interface p4", "switchport mode trunk");
  config(l, "Q", "ip igmp snooping", "ip igmp snooping querier", "interface p1", "switchport mode trunk");
  l.on("A", "wait 40");
  const out = l.on("S", "show ip igmp snooping");
  assert.equal(out.split("\n").length, 2, out.slice(0, 500));
});

test("igmp: VLANs turned off are shown as ranges", () => {
  const l = open();
  config(l, "S", "ip igmp snooping", "no ip igmp snooping vlan 20-4094");
  const out = l.on("S", "show ip igmp snooping");
  assert.match(out, /VLANs 20-4094: snooping is off, multicast is flooded\./);
  assert.ok(out.split("\n").length < 5, out);
  config(l, "S", "ip igmp snooping vlan 21-4094");
  assert.match(l.on("S", "show ip igmp snooping"), /^VLAN 20: snooping is off, multicast is flooded\.$/m);
});
