// VTP at the console (cli/src/vtp.js; the protocol is engine/src/vtp.js).
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {blankDevice, canon} from "./helpers.js";

const priv = (b, d) => createSession(b, d, {mode: "priv"});
const conf = (b, d) => createSession(b, d, {mode: "config"});
const apply = (s, ...cmds) => { for (const c of cmds) { const o = s.exec(c).output; assert.ok(!o.startsWith("%"), `${c} -> ${o}`); } };
const show = (b, d, c) => priv(b, d).exec(c).output;
const node = (b, d) => b.spec().nodes.find(n => n.name === d);
/** Switches in a row on trunks e2 - e1, each with a PC on port p in VLAN 10. */
const lab = (...names) => ({
  nodes: [...names.map((name, i) => ({name, kind: "switch", vlans: {...(i ? {e1: {trunk: "all"}} : {}), ...(i < names.length - 1 ? {e2: {trunk: "all"}} : {}), p: {access: 10}}})),
    ...names.map((name, i) => ({name: `PC-${name}`, kind: "host", ifaces: {eth0: `10.0.10.${i + 1}/24`}}))],
  links: [...names.slice(1).map((n, i) => [`${names[i]}:e2`, `${n}:e1`]), ...names.map(n => [`PC-${n}:eth0`, `${n}:p`])]});
/** S1 server, S2 client, domain lab, VLANs 10 (sales) and 20 made on S1. */
function synced() {
  const b = engineBackend(lab("S1", "S2"));
  apply(conf(b, "S1"), "vtp domain lab", "vtp mode server");
  apply(conf(b, "S2"), "vtp mode client");
  apply(conf(b, "S1"), "vlan 10", "name sales", "exit", "vlan 20");
  return b;
}
function roundTrip(b, d) {
  const text = show(b, d, "show running-config"), r = engineBackend(blankDevice(b.spec(), d)), s = conf(r, d);
  for (const line of text.split("\n")) if (!/^\s*(!|end$)/.test(line)) { const o = s.exec(line.trim()).output; assert.ok(!o.startsWith("%"), `${d}: ${line} -> ${o}`); }
  assert.equal(show(r, d, "show running-config"), text);
  return r;
}

test("VLANs made on the server arrive on the client", () => {
  const b = synced();
  assert.match(show(b, "S2", "show vlan brief"), /10\s+sales\s+active\s+p/);
  assert.match(show(b, "S2", "show vlan brief"), /20\s+VLAN0020/);
  assert.equal(node(b, "S2").vtp.domain, "lab", "learned");
  assert.equal(node(b, "S2").vtp.revision, node(b, "S1").vtp.revision);
  assert.deepEqual(Object.keys(node(b, "S2").vlanDb), ["10", "20"]);
  assert.match(show(b, "S2", "show running-config"), /vtp mode client\n(.*\n)*?vtp domain lab/);
});
test("each change to the shared VLANs on a server with a domain raises the revision", () => {
  const b = synced(), rev = () => node(b, "S1").vtp.revision ?? 0, s = conf(b, "S1");
  assert.equal(rev(), 2, "name sales and vlan 20; VLAN 10 was there already, for the port in it");
  apply(s, "vlan 10", "name sales", "exit"); assert.equal(rev(), 2, "nothing changed");
  apply(s, "no vlan 20"); assert.equal(rev(), 3);
  assert.doesNotMatch(show(b, "S2", "show vlan brief"), /VLAN0020/);
});
test("a new domain or a turn through transparent resets the revision", () => {
  const b = engineBackend(lab("S1", "S2")), rev = () => node(b, "S1").vtp.revision ?? 0, s = conf(b, "S1");
  apply(s, "vtp domain lab", "vlan 30", "exit"); assert.equal(rev(), 1);
  apply(s, "vtp mode transparent", "vtp mode server"); assert.equal(rev(), 0);
  apply(s, "vlan 31", "exit"); assert.equal(rev(), 1);
  apply(s, "vtp domain other"); assert.equal(rev(), 0);
});
test("a switch reset to revision 0 while still connected takes the higher database back", () => {
  const b = synced(), s = conf(b, "S1");
  apply(s, "vtp mode transparent", "vlan 50", "exit", "vtp mode server");
  assert.equal(node(b, "S1").vtp.revision, 2);
  assert.doesNotMatch(show(b, "S1", "show vlan brief"), /VLAN0050/);
});
test("a client refuses to make, change or delete VLANs", () => {
  const b = synced(), s = conf(b, "S2");
  for (const c of ["vlan 30", "no vlan 10", "vlan 1"]) assert.match(s.exec(c).output, /^% This switch is a VTP client/, c);
  apply(s, "interface p");
  assert.match(s.exec("switchport access vlan 30").output, /cannot create it/);
  assert.equal(node(b, "S2").vlanDb["30"], undefined);
});
test("extended VLANs only in transparent or off", () => {
  const b = synced(), s = conf(b, "S1");
  assert.match(s.exec("vlan 2000").output, /^% .*transparent/);
  apply(s, "vtp mode transparent", "vlan 2000", "exit");
  assert.match(s.exec("vtp mode server").output, /^% .*2000/);
  assert.match(s.exec("vtp mode client").output, /^% .*2000/);
});
test("a wrong password keeps the VLANs apart and shows in the counters", () => {
  const b = engineBackend(lab("S1", "S2"));
  apply(conf(b, "S1"), "vtp domain lab", "vtp password red");
  apply(conf(b, "S2"), "vtp mode client", "vtp password blue");
  apply(conf(b, "S1"), "vlan 30");
  assert.doesNotMatch(show(b, "S2", "show vlan brief"), /VLAN0030/);
  assert.match(show(b, "S2", "show vtp counters"), /wrong password[^\n]*:\s+[1-9]/);
  assert.match(show(b, "S2", "show vtp password"), /blue/);
  apply(conf(b, "S2"), "vtp password red");
  assert.match(show(b, "S2", "show vlan brief"), /VLAN0030/);
});
test("show vtp status, and what it says on a switch without VTP", () => {
  const b = synced(), out = show(b, "S2", "show vtp status");
  assert.match(out, /Mode\s*:\s*client/); assert.match(out, /Domain\s*:\s*lab/); assert.match(out, /Revision\s*:\s*2/); assert.match(out, /Version\s*:\s*1/);
  assert.equal(priv(b, "S2").exec("show vtp status | json").json.revision, 2);
  const plain = engineBackend(lab("S1", "S2"));
  assert.match(show(plain, "S1", "show vtp status"), /not set up[^]*sends no VTP messages/);
  assert.doesNotMatch(show(plain, "S1", "show running-config"), /vtp/);
  assert.equal(node(plain, "S1").vtp, undefined);
});
test("version 3 and pruning are not simulated", () => {
  const s = conf(engineBackend(lab("S1", "S2")), "S1");
  assert.match(s.exec("vtp version 3").output, /^% .*version 3 is not simulated/);
  assert.match(s.exec("vtp pruning").output, /vtp pruning is not supported/);
});
test("version 2 set on the server reaches the client", () => {
  const b = synced(); apply(conf(b, "S1"), "vtp version 2");
  assert.match(show(b, "S2", "show vtp status"), /Version\s*:\s*2/);
});
test("no forms put things back; with nothing left the switch is silent again", () => {
  const b = engineBackend(lab("S1", "S2")), s = conf(b, "S1");
  apply(s, "vtp mode client", "vtp domain lab", "vtp password a", "vtp version 2");
  apply(s, "no vtp password", "no vtp version", "no vtp mode");
  assert.deepEqual(node(b, "S1").vtp, {mode: "server", domain: "lab"});
  apply(s, "no vtp domain");
  assert.equal(node(b, "S1").vtp, undefined);
});
test("the running configuration pastes back, for a server, a client and a transparent switch", () => {
  const b = synced();
  apply(conf(b, "S1"), "vtp password red", "vtp version 2");
  roundTrip(b, "S1"); roundTrip(b, "S2");
  assert.doesNotMatch(show(b, "S2", "show running-config"), /^vlan /m, "a client's VLANs are not part of its configuration");
  apply(conf(b, "S2"), "vtp mode transparent", "vlan 2000", "exit");
  const r = roundTrip(b, "S2");
  assert.deepEqual(canon(node(r, "S2").vlanDb), canon(node(b, "S2").vlanDb));
});
test("VLANs and VTP settings stay through a save, an erase and a restart, like vlanDb", () => {
  const b = synced();
  apply(priv(b, "S2"), "write memory");
  assert.equal(b.unsaved("S2"), false);
  apply(conf(b, "S1"), "vlan 30", "exit");
  show(b, "S2", "show vlan brief");
  assert.equal(b.unsaved("S2"), false, "learned VLANs are not unsaved work");
  b.eraseStartup("S2"); b.reload("S2");
  assert.equal(node(b, "S2").vtp.mode, "client");
  assert.match(show(b, "S2", "show vlan brief"), /VLAN0030/);
  assert.match(show(b, "S2", "show vtp status"), /Revision\s*:\s*3/);
});
test("a switch with a higher revision wipes the server's VLANs when it is connected", () => {
  const spec = lab("S1", "OLD");
  spec.nodes[0] = {...spec.nodes[0], vtp: {mode: "server", domain: "lab", revision: 2}, vlanDb: {10: {name: "sales"}}};
  spec.nodes[1] = {...spec.nodes[1], vtp: {mode: "client", domain: "lab", revision: 8}, vlanDb: {99: {name: "old"}}};
  const b = engineBackend(spec);
  assert.match(show(b, "S1", "show vlan brief"), /99\s+old/);
  assert.doesNotMatch(show(b, "S1", "show vlan brief"), /sales/);
  assert.match(show(b, "S1", "show running-config"), /vlan 99\n name old/);
});
test("help for vtp", () => {
  const s = conf(engineBackend(lab("S1", "S2")), "S1");
  const help = s.exec("vtp ?").output;
  for (const w of ["mode", "domain", "password", "version"]) assert.match(help, new RegExp(w));
});

/** Type the running configuration of a switch set up by `from` into a lone switch that was first set up by `into`. */
function paste(from, into) {
  const a = engineBackend(lab("S1")), b = engineBackend(lab("S1"));
  apply(conf(a, "S1"), ...from);
  apply(conf(b, "S1"), ...into);
  const s = conf(b, "S1");
  for (const line of show(a, "S1", "show running-config").split("\n")) if (!/^\s*(!|end$)/.test(line)) { const o = s.exec(line.trim()).output; assert.ok(!o.startsWith("%"), `${into.join(", ")}: ${line} -> ${o}`); }
  return b;
}
const made = (mode, id) => ["vtp domain lab", `vtp mode ${mode}`, `vlan ${id}`, "name pasted", "exit"];
const TARGETS = {server: ["vtp mode server", "vtp domain lab"], "another domain": ["vtp mode server", "vtp domain other", "vlan 30", "exit"], client: ["vtp mode client", "vtp domain other"],
  transparent: ["vtp mode transparent"], off: ["vtp mode off"], unset: []};
test("a server's running configuration pastes into a switch in any mode or domain", () => {
  for (const [name, into] of Object.entries(TARGETS)) {
    const b = paste(made("server", 20), into);
    assert.match(show(b, "S1", "show vlan brief"), /20\s+pasted/, name);
    assert.equal(node(b, "S1").vtp.mode, "server", name);
    assert.equal(node(b, "S1").vtp.domain, "lab", name);
  }
});
test("the running configuration of a transparent or off switch with extended VLANs pastes into a server, a client and the rest", () => {
  for (const mode of ["transparent", "off"]) for (const [name, into] of Object.entries(TARGETS)) {
    const b = paste(made(mode, 2000), into);
    assert.match(show(b, "S1", "show vlan brief"), /2000\s+pasted/, `${mode} into ${name}`);
    assert.equal(node(b, "S1").vtp.mode, mode);
  }
});
test("a client's running configuration pastes into a server", () => {
  const b = paste(["vtp mode client", "vtp domain lab"], TARGETS.server);
  assert.equal(node(b, "S1").vtp.mode, "client");
});
test("the same revision with other VLANs shows in the counters", () => {
  const spec = lab("S1", "S2");
  for (const [i, id] of [31, 32].entries()) Object.assign(spec.nodes[i], {vtp: {mode: "server", domain: "lab", revision: 2}, vlanDb: {10: {}, [id]: {}}});
  const b = engineBackend(spec);
  assert.match(show(b, "S1", "show vtp counters"), /Same revision, other VLANs\s*: [1-9]/);
  assert.match(show(b, "S1", "show vlan brief"), /VLAN0031/);
  assert.doesNotMatch(show(b, "S1", "show vlan brief"), /VLAN0032/);
});
