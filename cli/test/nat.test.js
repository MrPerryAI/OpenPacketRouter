// NAT: ip nat inside/outside, ip nat inside source overload/static, show ip nat, the spec they make, the engine's behaviour, the Linux rendering.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {linuxCommands} from "../src/backends/linux.js";
import {runActions} from "../../engine/src/index.js";
import {ROOT} from "./helpers.js";

const spec = () => JSON.parse(fs.readFileSync(path.join(ROOT, "examples/nat-lab/spec.json"), "utf8"));
const blank = () => { const s = spec(); s.nodes = s.nodes.map(n => n.name === "R" ? (({nat, ...r}) => r)(n) : n); return s; };
const run = (s, lines) => lines.map(l => s.exec(l).output);

test("configure NAT: the spec gets nat.inside/outside/overload/static", () => {
  const b = engineBackend(blank()), s = createSession(b, "R", {mode: "config"});
  const out = run(s, ["interface eth0", "ip nat inside", "exit", "interface eth1", "ip nat outside", "exit",
    "ip nat inside source overload 10.1.0.0/24", "ip nat inside source static 10.1.0.10 203.0.113.10",
    "ip nat inside source static tcp 10.1.0.20 80 203.0.113.1 8080", "end"]);
  assert.deepEqual(out.filter(Boolean), []);
  assert.deepEqual(b.spec().nodes.find(n => n.name === "R").nat, spec().nodes.find(n => n.name === "R").nat);
});

test("the engine translates what the CLI configured", () => {
  const b = engineBackend(blank()), s = createSession(b, "R", {mode: "config"});
  const ping = [{do: "ping", src: "B", dst: "203.0.113.50"}];
  assert.equal(runActions(b.spec(), ping)[0].result.ok, false);   // S has no route back to a private address
  run(s, ["interface eth0", "ip nat inside", "exit", "interface eth1", "ip nat outside", "exit", "ip nat inside source overload"]);
  assert.equal(runActions(b.spec(), ping)[0].result.ok, true);   // now S sees R's outside address
});

test("running-config shows NAT and replaying it rebuilds it", () => {
  const b = engineBackend(spec()), text = createSession(b, "R", {mode: "priv"}).exec("show running-config").output;
  for (const l of ["ip nat inside source overload 10.1.0.0/24", "ip nat inside source static 10.1.0.10 203.0.113.10",
    "ip nat inside source static tcp 10.1.0.20 80 203.0.113.1 8080", " ip nat inside", " ip nat outside"]) assert.ok(text.includes(l), l);
  const b2 = engineBackend(blank()), s2 = createSession(b2, "R", {mode: "config"});
  for (const l of text.split("\n")) if (l && l !== "!") s2.exec(l.trimStart());
  assert.deepEqual(b2.spec().nodes.find(n => n.name === "R").nat, spec().nodes.find(n => n.name === "R").nat);
});

test("mistakes are refused with a message", () => {
  const b = engineBackend(spec()), s = createSession(b, "R", {mode: "config"});
  assert.match(s.exec("ip nat inside source static 10.1.0.10 203.0.113.99").output, /already has a fixed outside address/);
  assert.match(s.exec("ip nat inside source static 10.1.0.77 203.0.113.10").output, /already mapped/);
  assert.match(s.exec("ip nat inside source static 10.1.0.20 80 203.0.113.1 8080").output, /%/);   // port forms need tcp or udp
  assert.match(s.exec("no ip nat inside source static 10.1.0.99 203.0.113.99").output, /No such fixed mapping/);
  s.exec("interface eth0"); s.exec("no ip nat"); assert.match(s.exec("no ip nat").output, /neither inside nor outside/);
  assert.match(createSession(b, "A", {mode: "config"}).exec("ip nat inside source overload").output, /%/);   // hosts do not translate
});

test("show ip nat translations lists fixed mappings and live flows; | json is data", () => {
  const b = engineBackend(spec()), p = createSession(b, "R", {mode: "priv"});
  const before = JSON.parse(p.exec("show ip nat translations | json").output).translations;
  assert.equal(before.length, 2); assert.ok(before.every(r => r.static));
  const acts = runActions(b.spec(), [{do: "ping", src: "B", dst: "203.0.113.50"}]);
  assert.equal(acts[0].result.ok, true);
  assert.match(p.exec("show ip nat statistics").output, /Inside interfaces:  eth0/);
  assert.match(p.exec("show ip nat translations").output, /Inside global/);
});

test("Linux rendering: dnat, snat, masquerade and the secondary outside address", () => {
  const b = engineBackend(spec()), cmds = linuxCommands(b.getConfig("R"), {kind: "router"});
  assert.ok(cmds.includes('nft add rule ip opr_nat pre iifname { "eth1" } ip daddr 203.0.113.10 dnat to 10.1.0.10'), cmds.join("\n"));
  assert.ok(cmds.includes('nft add rule ip opr_nat pre iifname { "eth1" } ip daddr 203.0.113.1 tcp dport 8080 dnat to 10.1.0.20:80'));
  assert.ok(cmds.includes('nft add rule ip opr_nat post iifname { "eth0" } oifname { "eth1" } ip saddr 10.1.0.10 snat to 203.0.113.10'));
  assert.ok(cmds.includes('nft add rule ip opr_nat post iifname { "eth0" } oifname { "eth1" } ip saddr 10.1.0.0/24 masquerade'));
  assert.ok(cmds.includes("ip addr add 203.0.113.10/24 dev eth1")); assert.equal(cmds.filter(c => c.startsWith("ip addr add 203.0.113.1/")).length, 1)   // R's own address is not added twice;
  assert.deepEqual(linuxCommands(b.getConfig("A"), {kind: "host"}).filter(c => c.includes("opr_nat")), []);
});

test("dynamic NAT with a pool: ip nat pool, ip nat inside source list ACL pool NAME [overload], statistics, translations, clear", () => {
  const sp = JSON.parse(fs.readFileSync(path.join(ROOT, "validate/nat/nat-pool-lab.json"), "utf8"));
  sp.nodes = sp.nodes.map(n => n.name === "R" ? (({nat, ...r}) => r)(n) : n);
  const b = engineBackend(sp), s = createSession(b, "R", {mode: "config"});
  const out = run(s, ["interface eth0", "ip nat inside", "exit", "interface eth1", "ip nat outside", "exit",
    "ip nat pool SMALL 203.0.113.101 203.0.113.102 netmask 255.255.255.0", "ip nat inside source list LAN pool SMALL", "end"]);
  assert.deepEqual(out.filter(Boolean), []);
  assert.deepEqual(b.spec().nodes.find(n => n.name === "R").nat.dynamic, [{acl: "LAN", pool: "SMALL"}]);
  const p = createSession(b, "R", {mode: "priv"});
  assert.match(p.exec("show running-config").output, /ip nat pool SMALL 203.0.113.101 203.0.113.102 netmask 255.255.255.0[\s\S]*ip nat inside source list LAN pool SMALL\n/);
  for (const h of ["B", "W", "A"]) createSession(b, h, {mode: "priv"}).exec("ping 203.0.113.50 repeat 1");
  const st = p.exec("show ip nat statistics").output;
  assert.match(st, /Pool SMALL: 203.0.113.101 - 203.0.113.102, netmask 255.255.255.0, 2 addresses, 2 in use \(100%\), 1 miss; used by list LAN/);
  const tr = p.exec("show ip nat translations").output;
  assert.match(tr, /---\s+203\.0\.113\.101\s+10\.1\.0\.11[\s\S]*---\s+203\.0\.113\.102\s+10\.1\.0\.20/);
  assert.match(tr, /86\d{3}s/);
  const lin = linuxCommands(b.getConfig("R"), {kind: "router"}).filter(c => /opr_nat|ip addr add 203/.test(c));
  assert.ok(lin.some(c => c.includes("snat to 203.0.113.101-203.0.113.102")), lin.join("\n"));
  assert.ok(lin.includes("ip addr add 203.0.113.101/24 dev eth1"), lin.join("\n"));
  assert.match(p.exec("clear ip nat translation *").output, /Cleared \d+ NAT translations/);
  assert.match(p.exec("show ip nat statistics").output, /2 addresses, 0 in use \(0%\), 1 miss/);
  const c = createSession(b, "R", {mode: "config"});
  assert.match(c.exec("no ip nat pool SMALL").output, /used by an `ip nat inside source` rule/);
  assert.match(c.exec("no access-list LAN").output, /./);   // not a numbered list
  assert.equal(c.exec("no ip access-list LAN").output, "");   // the rule that names it waits for it
  assert.match(p.exec("show ip nat statistics").output, /Waiting: .*LAN/);
  assert.equal(c.exec("no ip nat inside source list LAN pool SMALL").output, "");
  assert.equal(c.exec("no ip nat pool SMALL").output, "");
  assert.equal(b.spec().nodes.find(n => n.name === "R").nat.pools, undefined);
});

test("NAT timeout commands and DHCP conflict view",()=>{
 const b=engineBackend(spec()), s=createSession(b,"R",{mode:"config"});
 assert.equal(s.exec("ip nat translation icmp-timeout 5").output,"");
 assert.equal(nodeTimeout(),5);
 function nodeTimeout(){return b.spec().nodes.find(n=>n.name==="R").nat.timeouts.icmp;}
 s.exec("end");
 assert.match(s.exec("show running-config").output,/icmp-timeout 5/);
 assert.deepEqual(s.exec("show ip dhcp conflict | json").json,[]);
});

test("show ip dhcp conflict lists an address already occupied on the LAN",()=>{
 const network=JSON.parse(fs.readFileSync(path.join(ROOT,"validate/dhcp/dhcp-lan.json"),"utf8"));
 network.nodes[1].services.dhcp.range=["10.0.0.9","10.0.0.12"];
 delete network.nodes[1].services.dhcpPing;   // the validator turns the server's check off; here it is on
 const b=engineBackend(network), s=createSession(b,"SRV",{mode:"priv"});
 const rows=s.exec("show ip dhcp conflict | json").json;
 assert.deepEqual(rows.map(x=>x.ip),["10.0.0.9"]);
 assert.match(s.exec("show ip dhcp conflict").output,/Address in use/);
});
