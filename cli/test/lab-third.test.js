import test from "node:test";
import assert from "node:assert/strict";
import {loadDefs, freshBackend, prepare, applyConfig} from "../../tools/ccna-labs/lib.mjs";
import {runPracticeChecks} from "../src/checks.js";
import {spec as specMod} from "../src/engine-modules.js";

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

test("saved clocks survive reload and legacy snapshots compare cleanly", () => {
  const {b,sessions} = setup("ensa-07");
  for (const name of ["MON","SITE"]) {
    const s = sessions[name];
    s.exec("write memory");
    const n = b.spec().nodes.find(x => x.name === name);
    (n.startupConfig.node.management ||= {}).clock = n.management.clock;
    assert.equal(b.unsaved(name), false);
    delete n.startupConfig.node.management.clock;
    s.exec("reload");
    s.exec("");
    assert.ok(b.spec().nodes.find(x => x.name === name).management.clock);
  }
  assert.deepEqual(runPracticeChecks(b.exportSpec()).filter(r => r.status !== "done"), []);
});

for (const [under, command, old] of [
  ["router ospf 1","network 192.0.2.1 0.0.0.255 area 2","network 192.0.2.0/24 area 0.0.0.2"],
  ["router ospf 1","network 192.0.2.1 0.0.0.255 area 0","network 192.0.2.0/24"],
  ["router bgp 64512","neighbor 198.51.100.2 remote-as 64513\n network 192.0.2.0 mask 255.255.255.0","network 192.0.2.0/24"],
  ["router rip","network 10.0.0.0","network 10.0.0.0/8"],
  ["router eigrp 1","network 192.0.2.0 0.0.0.255","network 192.0.2.0/24"],
  ["ip dhcp pool P","network 192.0.2.0 255.255.255.0","range 192.0.2.1 192.0.2.254"],
  ["ip dhcp pool P","network 192.0.2.0 255.255.255.0","netmask 255.255.255.0"],
  ["","ntp master 3","service ntp 3"],
  ["interface fa0/1","spanning-tree guard root","spanning-tree root-guard"],
  ["interface fa0/1","spanning-tree bpduguard enable","spanning-tree bpdu-guard"],
]) test(under+" checks "+old+" both ways", () => {
  const sw = under.startsWith("interface"), device = sw ? "EAST" : "R1";
  const {b} = setup(sw ? "srwe-07" : "itn-07",{[device]:under+"\n "+command});
  const spec = b.exportSpec();
  spec.checks = [false,true].map(absent => ({type:"config",device,under,line:old,exact:true,absent,text:old}));
  assert.deepEqual(runPracticeChecks(spec).map(r=>r.status),["done","no"]);
});

for (const [id,device,cmd] of [
  ["net-14","R1","aaa authentication login default group tacacs+"],
  ["net-14","R1","line vty 0 4\n login authentication NOPE"],
  ["net-15","LAPTOP","dot1x supplicant username alice password wrong"],
  ["net-15","SRV","radius user alice password wrong"],
]) test(id+" catches "+device+" "+cmd, () => {
  const {b,sessions} = setup(id);
  assert.deepEqual(applyConfig({[device]:cmd},b,sessions).refused,[]);
  assert.ok(runPracticeChecks(b.exportSpec()).some(r=>r.status==="no"));
});

test("whole DHCP pools show the network and mask", () => {
  const {sessions} = setup("net-19");
  for (const vlan of [10,20]) assert.ok(sessions.R1.exec("show running-config").output.includes("network 10.19."+vlan+".0 255.255.255.0"));
});

// Every changed printed form, checked in the old spelling: found when it is there, and never "absent" while it is there.
const found = ["done","no"], missing = ["no","done"];
for (const [on, under, command, old, exact, want] of [
  ["itn-07", "router ospf 1", "network 192.0.2.1 0.0.0.255 area 2", "network 192.0.2.0/24 area 2", true, found],
  ["itn-07", "router ospf 1", "network 192.0.2.1 0.0.0.255 area 2", "network 192.0.2.0/24", false, found],
  ["itn-07", "router ospf 1", "network 192.0.2.1 0.0.0.255 area 2", "network 192.0.2.0/24", true, missing],
  ["itn-07", "router ospf 1", "network 192.0.2.1 0.0.0.255 area 2", "network 192.0.2.0/24 area 0", false, missing],
  ["itn-07", "router ospf 1", "network 192.0.2.1 0.0.0.255 area 0", "network 192.0.2.0/24 area 0.0.0.0", true, found],
  ["itn-07", "router ospf 1", "network 192.0.2.1 0.0.0.255 area 0", "network 192.0.2.0 0.0.0.255 area 0", true, found],
  ["itn-07", "router ospf 1", "network 192.0.2.1 0.0.0.255 area 0", "network 192.0.3.0/24", false, missing],
  ["itn-07", "router ospf 1", "network 192.0.2.1 0.0.0.255 area 0", "network 192.0.2.0/25", false, missing],
  ["itn-07", "router ospf 1", "network 192.0.2.1 0.0.0.255 area 0", "network 192.0.2.9/32", false, ["no","no"]],
  ["itn-07", "router ospf 1", "network interface g0/0 area 2", "network interface GigabitEthernet0/0 area 0.0.0.2", true, found],
  ["itn-07", "router ospf 1", "network interface g0/0 area 2", "network interface GigabitEthernet0/0", false, found],
  ["itn-07", "", "router ospf 1\n network 192.0.2.0 0.0.0.255 area 0", "network 192.0.2.0/24", true, found],
  ["itn-07", "router bgp 64512", "neighbor 198.51.100.2 remote-as 64513\n network 192.0.2.0 mask 255.255.255.0", "network 192.0.2.0/24", false, found],
  ["itn-07", "router bgp 64512", "neighbor 198.51.100.2 remote-as 64513\n network 192.0.2.0 mask 255.255.255.0", "network 192.0.2.0/25", false, missing],
  ["itn-07", "router rip", "network 10.0.0.0", "network 10.0.0.0", true, found],
  ["itn-07", "router rip", "network 172.16.0.0", "network 172.16.0.0", false, found],
  ["itn-07", "router rip", "network 10.0.0.0", "network 10.0.0.0/8", true, found],
  ["itn-07", "router eigrp 1", "network 192.0.2.0 0.0.0.255", "network 192.0.2.0 0.0.0.255", false, found],
  ["itn-07", "router eigrp 1", "network 10.0.0.0", "network 10.0.0.0/8", true, found],
  ["itn-07", "ip dhcp pool P", "network 192.0.2.0 255.255.255.0", "network 192.0.2.0", false, found],
  ["itn-07", "ip dhcp pool P", "network 192.0.2.0 255.255.255.0", "network 192.0.3.0 255.255.255.0", true, missing],
  ["itn-07", "", "ntp master 3", "service ntp", false, found],
  ["itn-07", "", "logging 192.0.2.9", "logging 192.0.2.9", true, found],
  ["srwe-07", "interface fa0/1", "spanning-tree guard root", "spanning-tree root-guard", false, found],
  ["srwe-07", "interface fa0/1", "spanning-tree bpduguard enable", "spanning-tree bpdu-guard", false, found],
]) test(`a check for "${old}"${exact ? " (whole line)" : ""} against ${command.replace(/\n */g, "; ")}`, () => {
  const device = on === "srwe-07" ? "EAST" : "R1";
  const {b} = setup(on, {[device]: (under ? under + "\n " : "") + command});
  const spec = b.exportSpec();
  spec.checks = [false,true].map(absent => ({type: "config", device, under, line: old, exact, absent, text: old}));
  assert.deepEqual(runPracticeChecks(spec).map(r => r.status), want);
});

const rows = b => runPracticeChecks(b.exportSpec());
const failing = b => rows(b).filter(r => r.status !== "done").map(r => r.text);
const typed = (id, commands) => {
  const s = setup(id);
  for (const [device, lines] of Object.entries(commands)) assert.deepEqual(applyConfig({[device]: lines}, s.b, s.sessions).refused, []);
  return s;
};

for (const command of [
  "router ospf 1\n network 203.0.113.1 0.0.0.3 area 0",
  "router ospf 1\n network 203.0.113.0 0.0.0.3 area 0",
  "router ospf 1\n network 203.0.113.1 0.0.0.0 area 0",
  "router ospf 1\n network 0.0.0.0 255.255.255.255 area 0",
  "interface g0/1\n ip ospf 1 area 0",
]) test("ensa-14 catches the provider's port put into OSPF by " + command.replace(/\n */g, "; "), () => {
  const {b} = typed("ensa-14", {HQ: command});
  assert.ok(failing(b).some(text => /HQ (keeps the provider|does not run OSPF)/.test(text)));
});

test("net-14: the login the lab teaches must work, and other correct forms pass", () => {
  for (const good of ["aaa authentication login default group radius local",
    "aaa authentication login REMOTE group tacacs+ local\n line vty 0 4\n  login authentication REMOTE"]) assert.deepEqual(failing(typed("net-14", {R1: good}).b), [], good);
  for (const bad of ["aaa authentication login default group tacacs+", "aaa authentication login default local group tacacs+",
    "aaa authentication login default group tacacs+ local none", "line vty 0 4\n login authentication NOPE"])
    assert.deepEqual(failing(typed("net-14", {R1: bad}).b), ["R1 checks SSH logins with the server and has a local backup"], bad);
});

test("net-14: plain-text 0 before a key or password is accepted", () => {
  const {b} = typed("net-14", {R1: "username local90 privilege 15 secret 0 Spare90Lab\n radius server SRV-RADIUS\n  key 0 Shared90Key\n exit\n tacacs server SRV-TACACS\n  key 0 Shared90Key"});
  assert.deepEqual(failing(b), []);
});

test("net-15: a wrong password is refused although the port first opened while no server answered", () => {
  const {b} = typed("net-15", {LAPTOP: "dot1x supplicant username alice password Wrong15Pass"});
  const failed = failing(b);
  assert.ok(failed.includes("The staff laptop reaches the file server"), failed.join("; "));
});

test("net-15: the RADIUS server may have any name", () => {
  const {b} = typed("net-15", {SW1: "no radius server SRV\n radius server OFFICE\n  address ipv4 10.15.99.10\n  key Office15Key"});
  assert.deepEqual(failing(b), []);
});

test("srwe-19: excluding the addresses one at a time passes, and leaving one out does not", () => {
  const each = skip => "no ip dhcp excluded-address 10.6.20.1 10.6.20.9\n" + [1,2,3,4,5,6,7,8,9].filter(n => n !== skip).map(n => " ip dhcp excluded-address 10.6.20." + n).join("\n");
  assert.deepEqual(failing(typed("srwe-19", {R1: each()}).b), []);
  assert.deepEqual(failing(typed("srwe-19", {R1: each(5)}).b), ["The first nine addresses of 10.6.20.0 are excluded"]);
});

test("net-19: phones numbered the wrong way round are caught", () => {
  const mac = name => defs.find(d => d.id.startsWith("net-19")).answer.R1.match(/mac-address (\S+)/g)[name === "PH1" ? 0 : 1];
  const {b} = typed("net-19", {R1: `ephone 1\n  no mac-address\n ephone 2\n  no mac-address\n ephone 1\n  ${mac("PH2")}\n ephone 2\n  ${mac("PH1")}`});
  assert.deepEqual(failing(b).filter(text => / can call /.test(text)), ["PH1 can call PH2", "PH2 can call PH1"]);
});

// The simulator settles "auto" opposite a port set to full on full, so those links carry no errors and pass.
for (const [files, router, passes] of [["full","full",true], ["auto","auto",true], ["half","full",false], ["half","auto",false], ["auto","full",true], ["full","auto",true]])
  test(`net-20: FILES ${files} with R1 ${router} ${passes ? "passes" : "is caught"}`, () => {
    const {b} = typed("net-20", {FILES: "interface eth0\n duplex " + files, R1: "interface g0/1\n duplex " + router});
    assert.equal(rows(b).find(r => r.text === "Both ends of the link agree on duplex").status, passes ? "done" : "no");
  });

test("net-20: the link trap stays visible after a later configuration trap", () => {
  const {sessions} = typed("net-20", {SW1: "snmp-server host 10.90.0.10 version 2c netops\n snmp-server enable traps\n interface fa0/2\n  shutdown"});
  sessions.NMS.exec("end");
  sessions.NMS.exec("wait 30");
  assert.match(sessions.NMS.exec("show monitoring").output, /Last trap: configuration changed[^\n]*\n  Earlier trap: [^\n]*(down|FastEthernet0\/2)/);
});

test("net-16: the addresses alone do not finish the lab; the switch does", () => {
  const def = defs.find(d => d.id.startsWith("net-16"));
  const b = freshBackend(def);
  assert.deepEqual(applyConfig(def.answer, b, {}).refused, []);
  assert.deepEqual(failing(b), ["PC1", "PC2", "WATCH"].map((n, i) => `${n} connects to switch port Fa0/${i + 1}`));
  assert.deepEqual(failing(setup("net-16").b), []);
});

test("a clock set by hand is kept but not written in the configuration", () => {
  const {sessions} = setup("ensa-07");
  assert.match(sessions.MON.exec("show clock").output, /2026/);
  sessions.MON.exec("end");
  assert.doesNotMatch(sessions.MON.exec("show running-config").output, /clock set/);
});

test("a PC or server says when a command needs configure terminal", () => {
  const {sessions} = setup("net-22");
  const [name] = Object.keys(sessions).filter(n => /^WEB|^BLUE/.test(n));
  const s = sessions[name];
  s.exec("end");
  assert.match(s.exec("service tcp-http 80").output, /type configure terminal first/);
  assert.doesNotMatch(s.exec("frobnicate now").output, /configure terminal/);
});

test("net-16: a switch port written short in a check is the same port", () => {
  const {b} = setup("net-16"), spec = b.exportSpec();
  spec.checks = [{type: "switchPort", device: "PC1", socket: "fa0/1", text: "PC1"}, {type: "switchPort", device: "PC1", socket: "fa0/2", text: "PC1"}];
  b.recable?.();
  assert.deepEqual(runPracticeChecks({...b.exportSpec(), checks: spec.checks}).map(r => r.status), ["done", "no"]);
});

// The same as saving the project and opening it again: every port and the server start together.
const reopened = (b, {cut = [], seconds = 200} = {}) => {
  const net = specMod.loadSpec(b.exportSpec());
  for (const end of cut) net.setLink(end, false);
  net._start();
  net.run(seconds);
  return net.node("SW1").dot1x.sessions().find(s => s.interface === "FastEthernet0/1");
};

test("net-15 reopened: a wrong password is not let in by critical access while the server's port is still starting", () => {
  for (const [commands, status, via] of [[{}, "authorized", "server"], [{LAPTOP: "dot1x supplicant username alice password Wrong15Pass"}, "unauthorized", null]]) {
    const got = reopened(typed("net-15", commands).b);
    assert.deepEqual([got.status, got.via], [status, via], JSON.stringify(commands));
  }
});

test("net-15 reopened with the server unplugged: critical access is still given, within two minutes", () => {
  for (const password of [{}, {LAPTOP: "dot1x supplicant username alice password Wrong15Pass"}]) {
    const got = reopened(typed("net-15", password).b, {cut: ["SRV:GigabitEthernet0"], seconds: 120});
    assert.deepEqual([got.status, got.via], ["authorized", "critical"]);
  }
});

test("show monitor session N shows that session, as the course types it", () => {
  const {sessions} = setup("net-13");
  assert.match(sessions.S1.exec("show monitor session 1").output, /FastEthernet0\/3/);
  assert.equal(sessions.S1.exec("show monitor session 2").output, "Session 2 is not set up");
});
