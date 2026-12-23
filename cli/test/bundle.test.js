import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

function pair() {
  const b = engineBackend({nodes: ["A","B"].map(name => ({name, kind:"switch", model:"S24"})),
    links: [23,24].map(i => ["A","B"].map(n => n+":FastEthernet0/"+i))});
  return ["A","B"].map(n => {
    const s = createSession(b,n,{mode:"priv"});
    return (...lines) => lines.map(line => {
      const out = s.exec(line).output;
      assert.doesNotMatch(out, /%|undefined/, line+" "+out);
      return out;
    }).at(-1);
  });
}
const block = (run,name) => run.split("!").find(b => b.trim().startsWith("interface "+name+"\n")) ?? "";
const group = ["conf t","int range fa0/23-24","channel-group 1 mode active","end"];
test("edit a live bundle after convergence", () => {
  const [a,b] = pair();
  a(...group); b(...group);
  assert.match(a("wait 60","show etherchannel summary"), /24\(P\)/);
  assert.match(a("conf t","vlan 10","end","show vlan brief"), /Po1/);
  a("conf t","int fa0/2","switchport mode access","switchport port-security","end","show vlan brief");
  a("conf t","int range fa0/23-24","switchport mode trunk","end","show vlan brief");
});
test("bundle aliases, inheritance and incompatible member", () => {
  const [a,b] = pair();
  a("conf t","int port-channel 1","description uplink","end");
  a(...group); b(...group);
  const run = a("conf t","int port-channel1","switchport mode trunk","switchport trunk native vlan 10",
    "switchport trunk allowed vlan 10,20","int po1","shutdown","end","show run");
  // the VLAN settings and shutdown are pushed to the members; the description labels the port-channel interface only, as on real switches
  for (const re of [/native vlan 10/g,/allowed vlan 10,20/g,/^ shutdown/gm]) assert.equal(run.match(re)?.length,3,run);
  assert.equal(run.match(/description uplink/g)?.length,1,run);
  assert.match(block(run,"Port-channel1"),/description uplink/);
  const trunks = a("conf t","int po1","no shut","end","wait 60","show interfaces trunk");
  assert.match(trunks,/Po1.*trunking/);
  assert.doesNotMatch(trunks,/0\/2[34]/);
  assert.match(a("conf t","int fa0/24","switchport trunk native vlan 20","end","wait 60","show etherchannel summary"),/23\(P\).*24\(s\)/);
  assert.match(a("conf t","int po1","switchport mode access","switchport access vlan 10","end","show vlan brief"),/10 .*Po1/);
});

test("every spelling selects the port-channel, and it exists before it has members", () => {
  const [a] = pair();
  for (const name of ["port-channel 1","port-channel1","po1","Po 1","Port-channel1"]) a("conf t","interface "+name,"end");
  a("conf t","int po1","switchport mode trunk","switchport trunk allowed vlan 10,20","end");
  assert.match(a("show run"),/interface Port-channel1\n switchport mode trunk\n switchport trunk allowed vlan 10,20/);
  a("conf t","no interface port-channel 1","end");
  assert.doesNotMatch(a("show run"),/Po1/);
});
test("a port that does not match an existing bundle is suspended", () => {
  const [a,b] = pair();
  a("conf t","int po1","switchport mode trunk","end");
  a("conf t","int fa0/23","switchport mode trunk","channel-group 1 mode active","end");
  b("conf t","int range fa0/23-24","switchport mode trunk","channel-group 1 mode active","end");
  const out = a("conf t","int fa0/24","channel-group 1 mode active");
  assert.match(out,/suspended/);
  assert.match(a("end","wait 60","show etherchannel summary"),/23\(P\).*24\(s\)/);
  assert.match(b("wait 1","show etherchannel summary"),/23\(P\).*24\(s\)/);
  a("conf t","int po1","switchport mode trunk","end");
  assert.match(a("wait 60","show etherchannel summary"),/23\(P\).*24\(P\)/);
});
test("VLAN, MAC and spanning-tree views name the bundle, not its members", () => {
  const [a,b] = pair();
  for (const s of [a,b]) s("conf t","vlan 10","exit","spanning-tree mode rapid-pvst",...group.slice(1,3),"end");
  const brief = a("wait 60","show vlan brief");
  assert.match(brief,/Po1/); assert.doesNotMatch(brief,/0\/2[34]/);
  assert.match(a("show spanning-tree"),/Po1/);
  assert.doesNotMatch(a("show spanning-tree"),/0\/2[34]/);
  assert.match(a("show interfaces status"),/Po1\s+connected/);
  a("conf t","int po1","switchport mode trunk","end");
  const trunks = a("wait 60","show interfaces trunk");
  assert.match(trunks,/Po1.*trunking/);
});
test("shutdown on the bundle and on one member", () => {
  const [a,b] = pair();
  a(...group); b(...group);
  a("wait 60","conf t","int po1","shutdown","end");
  assert.match(a("wait 5","show etherchannel summary"),/Po1\(SD\).*23\(D\).*24\(D\)/);
  a("conf t","int po1","no shutdown","end");
  assert.match(a("wait 60","show etherchannel summary"),/Po1\(SU\).*23\(P\).*24\(P\)/);
  a("conf t","int fa0/23","shutdown","end");
  assert.match(a("wait 5","show etherchannel summary"),/Po1\(SU\).*23\(D\).*24\(P\)/);
});
test("the running configuration rebuilds the bundle after save and reload", () => {
  const [a,b] = pair();
  a(...group); b(...group);
  a("conf t","int po1","description uplink","switchport mode trunk","switchport trunk allowed vlan 10,20","end");
  b("conf t","int po1","switchport mode trunk","switchport trunk allowed vlan 10,20","end");
  const before = a("show run");
  a("write","reload","yes");
  assert.equal(a("enable","show run"), before);
  assert.match(a("wait 60","show etherchannel summary"),/Po1\(SU\).*23\(P\).*24\(P\)/);
});
test("a structural change restarts a switch with a bundle without crashing", () => {
  const [a,b] = pair();
  a(...group); b(...group);
  a("wait 60","conf t","int po1","lacp rate fast","end","show etherchannel summary");
  assert.match(a("wait 60","show etherchannel summary"),/Po1\(SU\).*fast/);
});
test("a running configuration that mirrors a port-channel can be pasted into a new switch", () => {
  const [a,b] = pair();
  a(...group, "conf t", "monitor session 1 source interface po1 both", "monitor session 1 destination interface fa0/2", "end");
  const run = a("show running-config");
  assert.ok(run.indexOf("monitor session 1") > run.lastIndexOf("\ninterface "), "after the interfaces");
  b("conf t", ...run.split("\n").map(l => l.trim()).filter(l => l && !l.startsWith("!") && l !== "end" && !l.startsWith("hostname")), "end");
  assert.match(b("show running-config"), /monitor session 1 source interface Po1 both/);
});

test("paste a static channel on the peer without creating LACP neighbors", () => {
  const [a,b] = pair();
  a("conf t", "int range fa0/23-24", "channel-group 1 mode on", "end");
  const run = a("show running-config");
  b("conf t", ...run.split("\n").map(l => l.trim()).filter(l => l && !l.startsWith("!") && l !== "end" && !l.startsWith("hostname")), "end");
  assert.match(b("show etherchannel summary"), /Po1\(SU\)\s+-\s+on/);
  assert.doesNotMatch(b("show lacp neighbor"), /Channel group 1/);
});
