import test from "node:test";
import assert from "node:assert/strict";
import {loadDefs, freshBackend, prepare, applyConfig} from "../../tools/ccna-labs/lib.mjs";
import {runPracticeChecks} from "../src/checks.js";

const defs = await loadDefs();
function setup(id, answer) {
  const def = defs.find(d => d.id.startsWith(id));
  const b = freshBackend(def);
  const {sessions} = prepare(def, b);
  assert.deepEqual(applyConfig(answer ?? def.answer, b, sessions).refused, []);
  return {b, sessions};
}
for (const [id, device, commands] of [
  ["srwe-06","YARD",["spanning-tree mode rapid-pvst"]],
  ["srwe-14","SW1",["interface fa0/2\n ip dhcp snooping trust"]],
  ["ensa-10","BACKUP",["no service tftp"]],
  ["itn-10","SERVER",["ftp user alice Class-ftp","mail user bob@lab.test Class-mail"]],
  ["net-09","ANA",["ftp user share Peer92"]],
  ["net-09","SRV",["ftp user staff Srv92"]],
  ["net-14","SRV",["radius user netadmin password server90Lab","tacacs user netadmin password server90Lab","radius client 10.90.1.1 secret shared90Key","tacacs client 10.90.1.1 key shared90Key"]],
  ["net-14","R1",["username local90 privilege 15 secret spare90Lab","radius server SRV-RADIUS\n key shared90Key","tacacs server SRV-TACACS\n key shared90Key"]],
  ["ensa-03","R1",["no ip access-list standard HELP-CLIENTS\n ip access-list extended HELP-CLIENTS\n permit ip 10.13.1.0 0.0.0.255 any"]],
]) commands.forEach((cmd,i) => test(id+" rejects wrong settings on "+device+" "+i, () => {
  const {b,sessions} = setup(id);
  assert.deepEqual(applyConfig({[device]:cmd}, b,sessions).refused, []);
  assert.ok(runPracticeChecks(b.exportSpec()).some(r => r.status === "no"));
}));

for (const [id, device, commands, pattern] of [
  ["ensa-13","CAMPUS","router bgp 64512\n network 10.12.0.0 mask 255.255.255.0",/network 10.12.0.0 mask 255.255.255.0/],
  ["srwe-07","EAST","interface fa0/1\n spanning-tree bpdu-guard\n spanning-tree root-guard",/bpduguard enable\s+spanning-tree guard root/],
  ["srwe-03","LOWER","interface g0/1\n switchport mode trunk\n switchport trunk allowed vlan 10\n no switchport trunk allowed vlan",/^(?!.*allowed vlan 10)/s],
  ["srwe-17","R1","interface g0/0\n standby 1 ip 10.1.1.1\n standby 1 track g0/1 20",/track .*20/],
  ["itn-07","R1","interface g0/0\n ipv6 address 2001:db8::1/64\n ipv6 nd prefix 2001:db8::/64\n no ipv6 nd prefix 2001:db8::/64",/^(?!.*nd prefix)/s],
  ["itn-07","R1","ip host test 192.0.2.1\n no ip host test 192.0.2.1",/^(?!.*ip host test)/s],
  ["itn-07","R1","logging on\n logging 192.0.2.1\n ntp master 3",/logging host 192.0.2.1/],
  ["itn-07","R1","interface g0/0\n description os error 113\n ip address 192.0.2.1 255.255.255.0\n exit\n router ospf 1\n network 192.0.2.0/24\n passive-interface g0/0",/description os error 113.*network 192.0.2.0 0.0.0.255 area 0/s],
]) test(commands, () => {
  const s = setup(id,{[device]:commands}).sessions[device];
  const text = s.exec("show running-config").output;
  assert.match(text,pattern);
  assert.ok((text.match(/router ospf/g)||[]).length <= 1);
});

test("a blank SITE needs a save before uploading startup settings", () => {
  const {sessions} = setup("ensa-10");
  const s = sessions.SITE;
  const cmd = "copy startup-config tftp://10.18.1.10/startup-confg";
  assert.match(s.exec(cmd).output, /No startup configuration/);
  s.exec("write memory");
  assert.doesNotMatch(s.exec(cmd).output, /%/);
});

test("PVST defaults and a student's own backup description pass", () => {
  for (const id of ["srwe-06","ensa-10","net-14","itn-10","net-09","net-10","ensa-03","srwe-14"]) {
    const {b,sessions} = setup(id);
    if (id === "ensa-10") assert.deepEqual(applyConfig({SITE:"interface g0/0\n description Backup server"},b,sessions).refused, []);
    assert.deepEqual(runPracticeChecks(b.exportSpec()).filter(r => r.status !== "done"), [], id);
  }
});

test("server NTP and host ARP commands", () => {
  const {sessions} = setup("ensa-07",{MON:"ntp master 3",TECH:""});
  assert.match(sessions.MON.exec("show running-config").output,/ntp master 3/);
  assert.doesNotMatch(sessions.TECH.exec("clear arp-cache").output,/%/);
});

test("status distinguishes fixed from negotiated settings", () => {
  const {sessions} = setup("srwe-01");
  assert.match(sessions.SW1.exec("show interfaces status").output,/Fa0\/1 .*full\s+100\b/);
  assert.match(sessions.SW1.exec("show interfaces status").output,/Gi0\/1 .*a-full\s+a-\d+/);
});

test("tracking preserves the effective and configured priorities", () => {
  const {b,sessions} = setup("srwe-17");
  assert.deepEqual(applyConfig({R1:"interface g0/0\n standby 1 track g0/1 20\n interface g0/1\n shutdown"},b,sessions).refused, []);
  assert.match(sessions.R1.exec("show standby").output,/Priority 90 \(configured 110\)/);
});

test("NAT statistics reflect pool overload", () => {
  const {b,sessions} = setup("ensa-11");
  assert.deepEqual(applyConfig({EDGE:"no ip nat inside source list 1 pool PUBLIC\n ip nat inside source list 1 pool PUBLIC overload"},b,sessions).refused, []);
  assert.match(sessions.EDGE.exec("show ip nat statistics").output,/Overload: on/);
});

test("VLAN output wraps ports and keeps every name", () => {
  const {sessions} = setup("srwe-05",{CORE:""});
  const s = sessions.CORE, out = s.exec("show vlan brief").output;
  assert.ok(out.split("\n").every(line => line.length <= 100));
  assert.match(out,/Gi1\/0\/1,.*\n\s+Gi1\/0\/7,/);
  assert.match(out,/Gi1\/0\/24/);
});

test("a practice result preserves user-entered text containing an errno", () => {
  const {b} = setup("itn-10");
  const spec = b.exportSpec();
  spec.checks = [{type:"file", device:"SERVER", name:"os error 113", text:"File is present"}];
  assert.match(runPracticeChecks(spec)[0].seen, /os error 113/);
});
