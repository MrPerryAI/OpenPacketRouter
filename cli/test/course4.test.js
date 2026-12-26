// Running configurations that paste back, and what the exports leave out.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {linuxCommands} from "../src/backends/linux.js";
import {uciCommands} from "../src/backends/openwrt.js";
import {frrConfig} from "../src/backends/frr.js";

const net = () => engineBackend({format: "openpacketrouter.spec/1", name: "subs", nodes: [{name: "R1", kind: "router"}, {name: "S1", kind: "switch"}], links: [["R1:eth0", "S1:p1"]]});
const session = (b, mode = "priv") => { const s = createSession(b, "R1", {mode}); return line => s.exec(line).output; };
const ok = (run, ...lines) => { for (const line of lines) { const out = run(line); assert.ok(!/^\s*(\^\n)?% /m.test(out), `${line} -> ${out}`); } };
const block = (r, name) => r("do show running-config").split(`interface ${name}\n`)[1].split("\n!")[0];
/** Paste the running configuration's interface blocks and routing into a fresh router: everything is accepted and reads back the same. */
function pastes(b) {
  const text = createSession(b, "R1", {mode: "priv"}).exec("show running-config").output;
  const lines = text.split("\n").filter(l => l && !/^(!|end$|Building|Current)/.test(l));
  for (const backend of [net(), engineBackend(structuredClone(b.spec()))]) {
    ok(session(backend, "config"), ...lines.map(l => l.trim()));
    assert.equal(createSession(backend, "R1", {mode: "priv"}).exec("show running-config").output, text);
  }
}
for (const line of ["ip route 0.0.0.0 0.0.0.0 10.0.0.2 name Backup", "ipv6 router ospf 1;default-information originate always",
  "interface eth0.10;encapsulation dot1q 10;ip ospf cost 50;standby 1 priority 150;standby 1 timers 2 7;standby 1 preempt;vrrp 2 priority 120",
  "enable algorithm-type scrypt secret sample", "username test algorithm-type scrypt secret sample"]) test(line.split(" secret")[0], () => {
  const b = net(), r = session(b,"config");
  ok(r,...line.split(";"));
  const text = r("do show running-config");
  if (line.includes("scrypt")) assert.doesNotMatch(JSON.stringify(b.spec()), /sample/);
  else assert.ok(text.includes(line.split(";").at(-1)),text);
  assert.equal(session(engineBackend(structuredClone(b.spec())))("show running-config"),text);
  pastes(b);
});
for (const line of ["show ssh","show etherchannel port-channel","configure terminal;port-channel load-balance src-mac","configure terminal;interface vlan 1;ip address 10.0.0.1 255.255.255.0;exit;ip default-gateway 192.0.2.1"]) test(line,()=>{
 const s=createSession(net(),"S1",{mode:"priv"});
 ok(l=>s.exec(l).output,...line.split(";"));
});
test("quiet removal",()=>ok(session(net(),"config"),"no ip route 10.0.0.0 255.0.0.0 192.0.2.1","interface eth0","no ip ospf cost","no ip access-group 1 in"));
test("SSH reaches the IPv6 login prompt",()=>{
 const b=engineBackend({format:"openpacketrouter.spec/1",name:"ssh",nodes:[{name:"PC",kind:"host",ifaces6:{eth0:"2001:db8::2/64"}},{name:"R1",kind:"router",ifaces6:{eth0:"2001:db8::1/64"}}],links:[["PC:eth0","R1:eth0"]]});
 ok(session(b,"config"),"hostname Edge","ip domain-name example.test","username test secret sample","crypto key generate rsa modulus 1024","line vty 0 4","login local","transport input ssh");
 const s=createSession(b,"PC");
 assert.equal(s.exec("ssh -l test 2001:db8::1").output,"");
 s.exec("sample");
 assert.match(s.exec("show ssh").output,/2001:db8/);
});
