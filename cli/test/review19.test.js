// Second review of device power and recovery: labs that lock a console, the home router's one power switch, the VLAN database in flash and small items.
import test from "node:test";
import assert from "node:assert/strict";
import {engineBackend} from "../src/backends/engine.js";
import {createSession} from "../src/session.js";
import {runPracticeChecks} from "../src/checks.js";
import {loadDefs, freshBackend, prepare, applyConfig} from "../../tools/ccna-labs/lib.mjs";
import {newHomeRouter, isHomeRouter} from "../../studio/src/homeRouter.js";
import {addressProblem, matchesCapture, cleanCapture} from "../../studio/src/capture.js";
import {simulate} from "../../studio/src/sim.js";
import {runActions} from "../../engine/src/spec.js";

const defs = await loadDefs();
const enter = (s, ...lines) => { let out = ""; for (const l of lines) { out = s.exec(l).output; assert.doesNotMatch(out, /^%|\n%/, `${l}: ${out}`); } return out; };
const reopen = b => engineBackend(JSON.parse(JSON.stringify(b.exportSpec())));

/** The lab solved, then `extra` typed on top: the sentences of the checks that are not done. */
function left(id, device, extra) {
  const def = defs.find(d => d.id === id), b = freshBackend(def), {sessions} = prepare(def, b);
  applyConfig(def.answer, b, sessions);
  assert.deepEqual(applyConfig({[device]: extra + "\ndo write memory"}, b, sessions).refused, []);   // saved, so that only the lock itself is in question
  return runPracticeChecks(b.exportSpec()).filter(r => r.status !== "done").map(r => r.text);
}

const OPEN_CONSOLES = [
  ["net-23-password-recovery", "R1", "line console 0\nno password\nlogin"],
  ["net-23-password-recovery", "R1", "line console 0\nlogin local"],
  ["net-23-password-recovery", "R1", "line console 0\nno login"],
  ["net-23-password-recovery", "R1", "aaa new-model\naaa authentication login default none"],
  ["itn-01-first-config", "BR1", "line console 0\nno password"],
  ["itn-01-first-config", "BR1", "line console 0\nlogin local"],
  ["itn-01-first-config", "SW1", "line console 0\nlogin local"],
  ["net-05-telnet-and-ssh", "LEGACY", "line vty 0 4\nno password"],
  ["net-05-telnet-and-ssh", "LEGACY", "line vty 0 4\nlogin local"],
];
for (const [id, device, extra] of OPEN_CONSOLES)
  test(`${id}: ${device} with "${extra.replaceAll("\n", ", ")}" is not finished`, () => assert.notDeepEqual(left(id, device, extra), []));

test("net-23: hiding the old passwords is not changing them", () => {
  const def = defs.find(d => d.id === "net-23-password-recovery"), b = freshBackend(def), {sessions} = prepare(def, b);
  applyConfig({R1: "service password-encryption\nconfig-register 0x2102\ndo write memory"}, b, sessions);
  assert.ok(runPracticeChecks(b.exportSpec()).some(r => r.status !== "done" && /console password/.test(r.text)));
});

const home = () => { const h = newHomeRouter("WRT1"); return {version: 1, nodes: [...h.nodes, {name: "PC1", kind: "host", ifaces: {eth0: "dhcp"}}, {name: "PC2", kind: "host", ifaces: {eth0: "dhcp"}}],
  links: [...h.links, ["PC1:eth0", "WRT1-LAN:FastEthernet0/1"], ["PC2:eth0", "WRT1-LAN:FastEthernet0/2"]]}; };
const off = b => b.exportSpec().nodes.filter(n => n.powerOff).map(n => n.name).sort();
const PARTS = ["WRT1", "WRT1-AP", "WRT1-LAN"];

for (const part of PARTS) test(`a home router has one power switch: power off at ${part} turns off every part, and on again`, () => {
  const b = engineBackend(home()), s = createSession(b, part, {console: true});
  enter(s, "power off");
  assert.deepEqual(off(b), PARTS);
  const again = reopen(b);
  assert.deepEqual(off(again), PARTS);
  assert.equal(again.run("PC1", {do: "ping", dst: "192.168.0.1"}).ok, false);
  enter(createSession(again, part, {console: true}), "power on");
  assert.deepEqual(off(again), []);
});

test("a home router that was erased starts from factory settings once, then keeps its setup again", () => {
  const b = engineBackend(home()), s = createSession(b, "WRT1", {mode: "priv"});
  enter(s, "configure terminal", "hostname Attic", "end", "write erase");
  b.reload("WRT1");
  assert.notEqual(b.getConfig("WRT1").system.config.hostname, "Attic");
  enter(createSession(b, "WRT1", {mode: "priv"}), "configure terminal", "hostname Loft", "end");
  b.reload("WRT1");
  assert.equal(b.getConfig("WRT1").system.config.hostname, "Loft");
});

test("a home router keeps its setup through a power cut", () => {
  const b = engineBackend(home()), s = createSession(b, "WRT1", {mode: "priv"});
  enter(s, "configure terminal", "hostname Attic", "end");
  b.power("WRT1", false); b.power("WRT1", true);
  assert.equal(b.getConfig("WRT1").system.config.hostname, "Attic");
  assert.deepEqual(off(b), []);
  s.exec("reload"); assert.doesNotMatch(s.prompt(), /Save/); s.exec("");
  assert.equal(b.getConfig("WRT1").system.config.hostname, "Attic");
});

const sw = () => ({version: 1, nodes: [{name: "SW", kind: "switch", model: "S8"}, {name: "PC1", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}], links: [["PC1:eth0", "SW:FastEthernet0/1"]]});
const vlans = s => s.exec("show vlan brief").output;
const cycle = {
  "reload": s => { s.exec("reload"); if (/Save\?/.test(s.prompt())) s.exec("no"); s.exec(""); enter(s, "enable"); },
  "power off and on": s => { s.exec("power off"); if (/Save\?/.test(s.prompt())) s.exec("no"); if (/confirm/.test(s.prompt())) s.exec(""); s.exec("power on"); enter(s, "enable"); },
  "erase startup-config and reload": s => { enter(s, "erase startup-config"); s.exec("reload"); if (/Save\?/.test(s.prompt())) s.exec("no"); s.exec(""); if (/setup/.test(s.prompt())) s.exec("no"); enter(s, "enable"); },
};
for (const [how, run] of Object.entries(cycle)) test(`a switch keeps its VLANs through ${how} without write memory`, () => {
  const b = engineBackend(sw()), s = createSession(b, "SW", {console: true});
  enter(s, "enable", "configure terminal", "vlan 10", "name staff", "interface fa0/1", "switchport mode access", "switchport access vlan 10", "end");
  run(s);
  assert.match(vlans(s), /^10\s+staff/m);
  assert.doesNotMatch(s.exec("show running-config").output, /switchport access vlan 10/, "port settings are configuration, and were not saved");
  assert.match(vlans(createSession(reopen(b), "SW", {mode: "priv"})), /^10\s+staff/m);
});

test("a removed VLAN stays removed, and VLANs alone are nothing to save", () => {
  const b = engineBackend(sw()), s = createSession(b, "SW", {console: true});
  enter(s, "enable", "configure terminal", "vlan 10", "end", "write memory", "configure terminal", "no vlan 10", "vlan 20", "end");
  assert.equal(b.unsaved("SW"), false);
  cycle.reload(s);
  assert.match(vlans(s), /^20\s/m);
  assert.doesNotMatch(vlans(s), /^10\s/m);
});

test("show startup-config shows the saved file, without VLANs made after the save", () => {
  const b = engineBackend(sw()), s = createSession(b, "SW", {console: true});
  enter(s, "enable", "write memory", "configure terminal", "vlan 30", "end");
  assert.doesNotMatch(s.exec("show startup-config").output, /^vlan 30$/m);
});

test("show flash lists the saved configuration of a switch, also after it was renamed back", () => {
  const b = engineBackend(sw()), s = createSession(b, "SW", {console: true});
  enter(s, "enable", "write memory");
  assert.match(s.exec("show flash").output, /config\.text/);
  b.renameStartup("SW", "flash:config.text", "flash:config.old");
  assert.doesNotMatch(s.exec("show flash").output, /config\.text/);
  enter(s, "rename flash:config.old flash:config.text");
  assert.match(s.exec("show flash").output, /config\.text/);
});

const dns = records => ({version: 1, nodes: [{name: "A", kind: "host", ifaces: {e: "10.0.0.1/24"}}, {name: "S", kind: "server", ifaces: {e: "10.0.0.2/24"}, services: {dns: {}, ...(records ? {dnsRecords: records} : {})}}], links: [["A:e", "S:e"]]});

test("a name with and without its final dot is one name in a DNS record", () => {
  const b = engineBackend(dns()), s = createSession(b, "S", {mode: "priv"});
  enter(s, "configure terminal", "ip dns record lan mx 10 mail.lan", "ip dns record LAN. mx 10 mail.lan.", "end");
  assert.equal(b.exportSpec().nodes[1].services.dnsRecords.length, 1);
  enter(s, "configure terminal", "no ip dns record lan. mx");
  assert.equal(b.exportSpec().nodes[1].services.dnsRecords, undefined);
});

test("an alias that leads to no address says so", () => {
  for (const records of [[{name: "a.lan", type: "CNAME", value: "b.lan"}, {name: "b.lan", type: "CNAME", value: "a.lan"}], [{name: "a.lan", type: "CNAME", value: "gone.lan"}]]) {
    const b = engineBackend(dns(records)), out = createSession(b, "A", {mode: "priv"}).exec("nslookup a.lan 10.0.0.2").output;
    assert.match(out, /alias .*leads to no address/, out);
    assert.doesNotMatch(out, /no such name/);
  }
});

test("a test from a device that is off says it is off", () => {
  const spec = dns(); spec.nodes[0].powerOff = true;
  for (const action of [{do: "ping", src: "A", dst: "10.0.0.2"}, {do: "traceroute", src: "A", dst: "10.0.0.2"}, {do: "nslookup", src: "A", name: "x.lan", server: "10.0.0.2"}]) {
    assert.equal(runActions(spec, [action])[0].result.error, "A is turned off", action.do);
    const sim = simulate(spec, [action]);
    assert.match(JSON.stringify(sim.actions[0]), /A is turned off/, action.do);
  }
});

test("the address filter takes an IPv6 network", () => {
  assert.equal(addressProblem("2001:db8::/64"), "");
  assert.notEqual(addressProblem("2001:db8::/129"), "");
  const step = {kind: "icmpv6", from: "A", to: "B", addrs: ["2001:db8::5"]};
  assert.equal(matchesCapture(cleanCapture({address: "2001:db8::/64"}), step), true);
  assert.equal(matchesCapture(cleanCapture({address: "2001:db8:1::/64"}), step), false);
});

test("an address the server holds answers a reverse lookup, as dnsmasq does", () => {
  const spec = dns(); spec.nodes[1].services = {dns: {"mail.lan": "10.0.0.2", "files.lan": "10.0.0.2"}};
  const [ptr, txt] = runActions(spec, ["PTR", "TXT"].map(type => ({do: "dns", src: "A", server: "10.0.0.2", name: "2.0.0.10.in-addr.arpa", type}))).map(a => a.result);
  assert.deepEqual(ptr.records.map(r => r.value), ["mail.lan"]);
  assert.equal(txt.rcode, "NXDOMAIN");
});

test("a plain dns action answers with the address alone", () => {
  const spec = dns(); spec.nodes[1].services = {dns: {"a.lan": "10.0.0.2"}};
  assert.deepEqual(runActions(spec, [{do: "dns", src: "A", server: "10.0.0.2", name: "a.lan"}])[0].result, {ok: true, from: "10.0.0.2", answer: "10.0.0.2"});
});

// ---- the recheck: resetting a switch, look-alike names, break on a home router, a voice VLAN on a generic switch

const made = () => {
  const b = engineBackend(sw()), s = createSession(b, "SW", {console: true});
  enter(s, "enable", "configure terminal", "vlan 10", "name staff", "interface fa0/1", "switchport mode access", "switchport access vlan 10", "end", "write memory");
  return {b, s};
};
const ids = s => [...vlans(s).matchAll(/^(\d+)\s/gm)].map(m => +m[1]);
const dir = s => s.exec("dir flash:").output;
const del = (s, command) => {
  s.exec(command); assert.match(s.prompt(), /^Delete filename \[vlan\.dat\]\? /);
  s.exec(""); assert.match(s.prompt(), /^Delete flash:vlan\.dat\? \[confirm\]/);
  assert.match(s.exec("").output, /Deleted/);
};
const restart = s => { s.exec("reload"); if (/Save\?/.test(s.prompt())) s.exec("no"); s.exec(""); if (/setup/.test(s.prompt())) s.exec("no"); enter(s, "enable"); };

test("dir flash: lists vlan.dat when there are VLANs", () => {
  const b = engineBackend(sw()), s = createSession(b, "SW", {console: true});
  enter(s, "enable");
  assert.doesNotMatch(dir(s), /vlan\.dat/);
  enter(s, "configure terminal", "vlan 10", "end");
  assert.match(dir(s), /vlan\.dat/);
  assert.match(s.exec("show flash").output, /vlan\.dat/);
});

for (const erase of ["erase startup-config", "write erase"]) for (const command of ["delete flash:vlan.dat", "delete flash:/vlan.dat", "delete vlan.dat"])
  test(`resetting a switch: ${erase}, ${command}, reload`, () => {
    const {b, s} = made();
    enter(s, erase);
    del(s, command);
    assert.doesNotMatch(dir(s), /vlan\.dat/);
    assert.ok(ids(s).includes(10), "the running VLANs stay until the restart");
    const again = reopen(b), t = createSession(again, "SW", {console: true});
    enter(t, "enable");
    assert.ok(ids(t).includes(10));
    assert.doesNotMatch(dir(t), /vlan\.dat/);
    for (const console of [s, t]) {
      restart(console);
      assert.deepEqual(ids(console).filter(id => id < 1002), [1]);
      assert.doesNotMatch(dir(console), /vlan\.dat/);
    }
    assert.deepEqual(ids(createSession(reopen(b), "SW", {mode: "priv"})).filter(id => id < 1002), [1]);
    enter(s, "configure terminal", "vlan 20", "end");
    assert.match(dir(s), /vlan\.dat/);
    restart(s);
    assert.ok(ids(s).includes(20));
  });

test("vlan.dat deleted without erasing: the VLANs go at the next power on, the port settings stay", () => {
  const {b, s} = made();
  del(s, "delete vlan.dat");
  b.power("SW", false); b.power("SW", true);
  const t = createSession(b, "SW", {mode: "priv"});
  assert.ok(!ids(t).includes(10));
  assert.match(t.exec("show running-config").output, /switchport access vlan 10/);
});

test("a VLAN made after vlan.dat was deleted brings the file back, and nothing is lost", () => {
  const {s} = made();
  del(s, "delete vlan.dat");
  enter(s, "configure terminal", "vlan 20", "end");
  assert.match(dir(s), /vlan\.dat/);
  restart(s);
  assert.ok(ids(s).includes(10) && ids(s).includes(20));
});

test("answering no keeps vlan.dat", () => {
  const {s} = made();
  s.exec("delete vlan.dat"); s.exec(""); s.exec("no");
  assert.match(dir(s), /vlan\.dat/);
});

const own = () => ({version: 1, nodes: [{name: "R1", kind: "router", model: "R2"}, {name: "R1-LAN", kind: "switch", model: "S8"}, {name: "R1-AP", kind: "host", model: "AP"}], links: []});

test("a student's own R1, R1-LAN and R1-AP are three separate devices", () => {
  assert.equal(isHomeRouter(own(), "R1"), false);
  const b = engineBackend(own()), s = createSession(b, "R1", {mode: "priv"});
  enter(s, "write memory", "configure terminal", "hostname CHANGED", "end");
  assert.doesNotMatch(s.exec("show startup-config").output, /CHANGED/);
  assert.equal(b.unsaved("R1"), true);
  b.power("R1-LAN", false);
  assert.deepEqual(off(b), ["R1-LAN"]);
});

test("a home router cannot be interrupted with break", () => {
  const b = engineBackend(home()), s = createSession(b, "WRT1", {console: true});
  enter(s, "enable"); s.exec("reload"); assert.doesNotMatch(s.exec("").output, /type break/);
  assert.match(s.exec("break").output, /^% A home router has no boot monitor/);
  assert.equal(b.unpowered("WRT1"), false);
});

test("a generic switch keeps a voice VLAN made and not saved, in vlan.dat; the port setting goes", () => {
  const spec = sw(); delete spec.nodes[0].model; spec.links = [["PC1:eth0", "SW:p1"]];
  const b = engineBackend(spec), s = createSession(b, "SW", {console: true});
  enter(s, "enable", "configure terminal", "interface p1", "switchport mode access", "switchport voice vlan 50", "end");
  assert.ok(ids(s).includes(50));
  b.power("SW", false); b.power("SW", true);
  const t = createSession(b, "SW", {mode: "priv"});
  assert.ok(ids(t).includes(50), vlans(t));
  assert.doesNotMatch(t.exec("show running-config").output, /voice vlan/);
});
