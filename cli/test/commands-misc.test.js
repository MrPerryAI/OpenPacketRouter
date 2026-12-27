// Commands people type from other platforms and labs: encapsulation dot1q, router ospf N, ip ospf N area A, passive-interface default,
// ip default-gateway on a switch, clear, ping options, wait; and the submode `exit` of RIPng.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const load = name => JSON.parse(fs.readFileSync(new URL(`../../examples/${name}/spec.json`, import.meta.url), "utf8"));
const at = (b, dev, mode = "priv") => createSession(b, dev, {mode});
const ok = (s, ...lines) => { for (const l of lines) { const o = s.exec(l).output; assert.ok(!/^%/m.test(o), `${l} -> ${o}`); } };
const node = (b, n) => b.spec().nodes.find(x => x.name === n);

test("encapsulation dot1q N on a subinterface: accepted on a subinterface only, another VLAN than the name replaces it, and printed", () => {
  const b = engineBackend(load("intervlan-roas")), s = at(b, "R", "config");
  ok(s, "interface eth0.10", "encapsulation dot1q 10");
  assert.match(s.exec("encapsulation dot1q 20").output, /^% eth0\.20 already carries VLAN 20/);
  ok(s, "encapsulation dot1q 30", "encapsulation dot1q 10");
  ok(s, "exit", "interface eth0");
  assert.match(s.exec("encapsulation dot1q 10").output, /belongs on a subinterface/);
  assert.match(createSession(b, "R", {mode: "priv"}).exec("show running-config").output, /interface eth0\.10\n encapsulation dot1q 10\n ip address/);
});

test("router ospf N keeps the process number; a second number is refused; ip ospf N area A is a per-interface network entry", () => {
  const b = engineBackend(load("nat-lab")), s = at(b, "R", "config"), r = node(b, "R");
  const [eth0, eth1] = Object.keys(r.ifaces);
  ok(s, "router ospf 7", "exit", `interface ${eth0}`, "ip ospf 7 area 0", "exit", `interface ${eth1}`, "ip ospf 7 area 1");
  assert.deepEqual(node(b, "R").ospf.networks, [eth0, {network: eth1, area: "0.0.0.1"}]);
  assert.equal(node(b, "R").ospf.processId, 7);
  assert.match(s.exec("ip ospf 8 area 0").output, /^% OSPF process 8 is not running on this router \(it runs process 7\)/);
  ok(s, "exit");
  assert.match(s.exec("router ospf 8").output, /^% This router already runs OSPF process 7/);
  assert.match(at(b, "R").exec("show running-config").output, /router ospf 7\n network interface \S+\n network interface \S+ area 1\n/);
  ok(s, "router ospf 7", "exit");
  assert.equal(node(b, "R").ospf.processId, 7);
});

test("passive-interface default marks every addressed interface; no passive-interface lets one speak (OSPF, RIP, RIPng)", () => {
  const b = engineBackend(load("nat-lab")), s = at(b, "R", "config"), eth = Object.keys(node(b, "R").ifaces);
  ok(s, "router ospf 1", "network 10.0.0.0/8", "passive-interface default", `no passive-interface ${eth[0]}`);
  assert.deepEqual(node(b, "R").ospf.passive, eth.slice(1));
  ok(s, "end", "configure terminal", "router rip", "network 10.0.0.0/8", "passive-interface default");
  assert.deepEqual(node(b, "R").rip.passive, eth);
  const c = engineBackend(load("ripng-chain")), r = c.devices().find(d => c.kind(d) === "router"), s2 = at(c, r, "config");
  ok(s2, "router ripng", "passive-interface default");
  assert.ok(node(c, r).ripng.passive.length > 0);
  assert.equal(s2.mode, "config-ripng");
  assert.equal(s2.exec("exit").output, ""); assert.equal(s2.mode, "config", "exit leaves RIPng configuration, not the whole configuration mode");
});

test("ip default-gateway works on a switch that has VLAN interfaces", () => {
  const b = engineBackend(load("l3-switch")), s = at(b, "SW1", "config");
  const before = node(b, "SW1").gw, svi = Object.values(node(b, "SW1").ifaces)[0].split("/")[0].split(".").slice(0, 3).join("."), gw = `${svi}.250`;
  ok(s, `ip default-gateway ${gw}`);
  assert.equal(node(b, "SW1").gw, gw);
  ok(s, "ip default-gateway 192.0.2.1");   // taken as typed, as real switches do; it just does not work (course4.test.js)
  assert.equal(node(b, "SW1").gw, "192.0.2.1");
  ok(s, "no ip default-gateway");
  assert.equal(node(b, "SW1").gw, undefined);
  assert.ok(before === undefined || before);
});

test("arp timeout is accepted on a subinterface that has no address yet", () => {
  const r = createSession(engineBackend(load("intervlan-roas")), "R", {mode: "priv"});
  for (const line of ["configure terminal", "interface eth0.30", "encapsulation dot1q 30", "arp timeout 60"]) assert.doesNotMatch(r.exec(line).output, /^%/, line);
  assert.match(r.exec("do show running-config").output, /interface eth0\.30\n(?: .*\n)*? arp timeout 60\n/);
});

test("arp timeout, clear arp-cache, and the age and state columns of the ARP table", () => {
  const b = engineBackend(load("nat-lab"));
  at(b, "B").exec("ping 203.0.113.50");
  const r = at(b, "R"), port = r.exec("show ip arp | json").json[0].interface;
  b.advance(150);
  assert.match(r.exec("show ip arp").output, /Age \(min\)[\s\S]* 2\b/);
  assert.equal(at(b, "B").exec("show arp | json").json[0].state, "stale");
  for (const line of ["configure terminal", `interface ${port}`, "arp timeout 100"]) assert.doesNotMatch(r.exec(line).output, /^%/, line);
  assert.match(r.exec("do show running-config").output, /\n arp timeout 100\n/);
  assert.equal(r.exec("do show arp | json").json.filter(e => e.interface === port).length, 0, "older than the new timeout");
  r.exec("no arp timeout"); r.exec("end");
  assert.doesNotMatch(r.exec("show running-config").output, /arp timeout/);
  at(b, "B").exec("ping 203.0.113.50");
  assert.match(r.exec("clear arp-cache").output, /^Cleared \d+ neighbor entr/);
  assert.equal(r.exec("show ip arp | json").json.length, 0);
});

test("clear ip nat translation *, clear arp, clear mac address-table dynamic, clear counters", () => {
  const b = engineBackend(load("nat-lab"));
  at(b, "B").exec("ping 203.0.113.50");
  const flows = () => at(b, "R").exec("show ip nat translations | json").json.translations.filter(t => !t.static).length;
  assert.ok(flows() > 0);
  assert.match(at(b, "R").exec("clear ip nat translation *").output, /^Cleared \d+ NAT translations?\./);
  assert.equal(flows(), 0);
  assert.ok(at(b, "R").exec("show arp | json").json.length > 0);
  assert.match(at(b, "R").exec("clear arp").output, /^Cleared \d+ neighbor entr/);
  assert.equal(at(b, "R").exec("show arp | json").json.length, 0);
  const frames = () => at(b, "R").exec("show interfaces | json").json.map(r => r.frames).filter(Boolean).reduce((n, f) => n + f.sent + f.received, 0);
  assert.ok(frames() > 0, "interfaces count frames");
  at(b, "R").exec("clear counters");
  assert.equal(frames(), 0);
  at(b, "B").exec("ping 203.0.113.50");
  assert.ok(frames() > 0, "and keep counting");
  const v = engineBackend(load("vlans")), sw = v.devices().find(d => v.kind(d) === "switch"), hs = v.devices().filter(d => v.kind(d) === "host");
  at(v, hs[0]).exec(`ping ${Object.values(node(v, hs[1]).ifaces)[0].split("/")[0]}`);
  assert.ok(at(v, sw).exec("show mac address-table | json").json.length > 0);
  assert.match(at(v, sw).exec("clear mac address-table dynamic").output, /^Cleared \d+ MAC address entr/);
  assert.equal(at(v, sw).exec("show mac address-table | json").json.length, 0);
});

test("ping repeat / size / source, and wait", () => {
  const b = engineBackend(load("nat-lab")), s = at(b, "B");
  const out = s.exec("ping 203.0.113.50 repeat 3").output;
  assert.equal(out.split("\n").filter(l => /^Reply from/.test(l)).length, 3);
  assert.match(out, /ping 203\.0\.113\.50: 3 sent, 3 answered/);
  assert.equal(s.exec("ping 203.0.113.50 repeat 3 | json").json.sent, 3);
  assert.match(s.exec("ping 203.0.113.50 size 1000 repeat 2").output, /2 sent, 2 answered/);
  const bytes = () => b.network().counters.get("B:eth0>R:eth0") ?? [...b.network().counters].filter(([k]) => k.startsWith("B:")).reduce((n, [, v]) => n + v, 0);
  assert.match(s.exec("ping 203.0.113.50 source 10.9.9.9").output, /^% 10\.9\.9\.9 is not an address of B/);
  assert.match(s.exec("ping 203.0.113.50 source nope").output, /^% nope is neither/);
  const own = Object.values(node(b, "B").ifaces)[0].split("/")[0];
  assert.match(s.exec(`ping 203.0.113.50 source ${own}`).output, /4 sent, 4 answered/);
  assert.match(s.exec("ping 203.0.113.50 repeat 0").output, /^% repeat is a whole number from 1 to 100/);
  assert.match(s.exec("ping 203.0.113.50 colour red").output, /^% Unknown ping option "colour"/);
  const t0 = b.network().time;
  assert.match(s.exec("wait 30").output, /Simulated time is now/);
  assert.ok(b.network().time >= t0 + 30);
  assert.ok(bytes() >= 0);
});

test("native VLAN is unique per parent and reversible", () => {
  const b = engineBackend(load("intervlan-roas")), s = at(b,"R","config");
  ok(s,"interface eth0.10","encapsulation dot1q 10 native");
  assert.match(at(b,"R").exec("show running-config").output,/dot1q 10 native/);
  ok(s,"exit","interface eth0.20");
  assert.match(s.exec("encapsulation dot1q 20 native").output,/already/);
  ok(s,"exit","interface eth0.10","encapsulation dot1q 10");
  assert.equal(node(b,"R").nativeSubinterfaces, undefined);
});

test("OSPF path limit, stub and area authentication survive edits", () => {
 const b=engineBackend(load("nat-lab")), s=at(b,"R","config");
 const port=Object.keys(node(b,"R").ifaces)[0];
 ok(s,"router ospf 7","maximum-paths 2","area 1 stub no-summary","area 1 authentication message-digest","exit","interface "+port,"ip ospf 7 area 1","ip ospf message-digest-key 1 md5 testkey");
 const cfg=at(b,"R").exec("show running-config").output;
 for(const part of ["maximum-paths 2","stub no-summary","authentication message-digest","message-digest-key 1 md5 testkey"]) assert.ok(cfg.includes(part),part);
});

test("show ip route follows live OSPF path limits",()=>{
 const spec=JSON.parse(fs.readFileSync(new URL("../../validate/ospf/ospf-equal.net",import.meta.url)));
 const b=engineBackend(spec), s=at(b,"R1");
 const paths=()=>s.exec("show ip route | json").json.filter(r=>r.prefix==="10.3.0.0/24").map(r=>r.nextHop);
 assert.deepEqual(paths(),["10.12.0.2","10.13.0.3"]);
 ok(s,"configure terminal","router ospf","maximum-paths 1","end");
 assert.deepEqual(paths(),["10.12.0.2"]);
 ok(s,"configure terminal","router ospf","no maximum-paths","end");
 assert.equal(paths().length,2);
});

test("unsupported protocol commands explain the limit", () => {
  const b = engineBackend(load("intervlan-roas"));
  const sw = at(b, b.spec().nodes.find(n => n.kind === "switch").name, "config");
  assert.equal(sw.exec("mls qos").output, "Quality of service is not simulated.");
  for (const c of ["vtp mode transparent","spanning-tree mode mst"])
    assert.match(sw.exec(c).output,/not supported/,c);
  const r = at(b,"R","config");
  ok(r,"interface eth0");
  assert.match(r.exec("ppp authentication chap").output,/not supported/);
});
