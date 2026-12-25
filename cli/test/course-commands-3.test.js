// Commands the course teaches that used to be refused: show running-config interface, VRRP in the taught form, SSH sign-in limits,
// ARP inspection validation, the RSA key listing, serial controllers typed as two words and no encapsulation dot1q.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {models} from "../src/engine-modules.js";

import {linuxCommands} from "../src/backends/linux.js";
import {uciCommands} from "../src/backends/openwrt.js";
import {frrConfig} from "../src/backends/frr.js";
import {readFileSync} from "node:fs";

const spec = () => ({format: "openpacketrouter.spec/1", name: "course3", nodes: [
  {name: "R1", kind: "router", model: "R4321"}, {name: "R2", kind: "router", ifaces: {eth0: "10.0.0.2/24"}},
  {name: "S1", kind: "switch", model: "S2960"}, {name: "L3", kind: "switch", model: "L3-24"}],
  links: [["R1:GigabitEthernet0/0/0", "S1:FastEthernet0/1"], ["R2:eth0", "S1:FastEthernet0/2"], ["L3:GigabitEthernet1/0/1", "S1:FastEthernet0/3"]]});
const open = (b, device) => { const s = createSession(b, device, {mode: "priv"}); return line => s.exec(line).output; };
const ok = (run, ...lines) => { for (const line of lines) { const out = run(line); assert.ok(!/^\s*(\^\n)?% /m.test(out), `${line} -> ${out}`); } };
const net = () => engineBackend(spec());

test("show running-config interface prints one interface, in every spelling", () => {
  const b = net(), r = open(b, "R1");
  ok(r, "configure terminal", "interface g0/0/0", "ip address 10.0.0.1 255.255.255.0", "description to S1", "no shutdown",
    "interface g0/0/0.10", "encapsulation dot1q 10", "ip address 10.0.10.1 255.255.255.0", "interface loopback 0", "ip address 1.1.1.1 255.255.255.255", "end");
  const full = r("show running-config");
  const block = name => { const at = full.indexOf(`interface ${name}\n`); return full.slice(at, full.indexOf("\n!", at)) + "\nend"; };
  const real = full.match(/^interface \S*0\/0\/0$/m)[0].slice(10);
  for (const line of ["show running-config interface g0/0/0", "show run int g0/0/0", "sh run interface gigabitEthernet 0/0/0", "show run int gig 0/0/0"])
    assert.equal(r(line), block(real), line);
  assert.equal(r("show run int g0/0/0.10"), block(`${real}.10`));
  for (const line of ["show run int lo0", "show run int loopback 0", "show run interface lo 0"]) assert.equal(r(line), block("Loopback0"), line);
  assert.match(r("show run int g0/0/0 | include address"), /^ ip address 10\.0\.0\.1 255\.255\.255\.0$/);
  assert.match(r("show run int g9/9"), /% /);
  assert.match(r("show run int ?"), /IFNAME|g.*0/i);
});

test("show running-config interface on switches: VLAN interfaces, port-channels and untouched VLAN 1", () => {
  const b = net(), s = open(b, "S1"), l = open(b, "L3");
  assert.equal(s("show run int vlan 1"), "interface vlan1\n shutdown\nend");
  ok(s, "configure terminal", "interface vlan 1", "ip address 10.0.0.3 255.255.255.0", "interface range fa0/4 - 5", "channel-group 1 mode active", "interface port-channel 1", "switchport mode trunk", "end");
  assert.match(s("show run int vlan1"), /^interface vlan1\n ip address 10\.0\.0\.3 255\.255\.255\.0\n[^]*end$/);
  for (const line of ["show run int port-channel 1", "show run int po1"]) assert.equal(s(line), "interface Port-channel1\n switchport mode trunk\nend", line);
  assert.match(s("show run int fa0/4"), /^interface \S+\n[^]*channel-group 1 mode active\nend$/);
  assert.match(s("show run int vlan 99"), /% /);
  ok(l, "configure terminal", "interface vlan 20", "ip address 10.0.20.1 255.255.255.0", "end");
  assert.match(l("show run int vlan 20"), /^interface vlan20\n ip address 10\.0\.20\.1/);
});

const pair = () => engineBackend({format: "openpacketrouter.spec/1", name: "vrrp", nodes: [
  {name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/24"}}, {name: "R2", kind: "router", ifaces: {eth0: "10.0.0.2/24"}}, {name: "S1", kind: "switch"}],
  links: [["R1:eth0", "S1:p1"], ["R2:eth0", "S1:p2"]]});

test("vrrp GROUP ip, priority and preempt work as the course types them", () => {
  const b = pair(), r1 = open(b, "R1"), r2 = open(b, "R2");
  ok(r1, "configure terminal", "interface eth0", "vrrp 1 ip 10.0.0.254", "vrrp 1 priority 150", "vrrp 1 preempt", "end");
  ok(r2, "configure terminal", "interface eth0", "vrr 1 ip 10.0.0.254", "end", "write");
  assert.deepEqual(b.spec().nodes[0].vrrp, [{iface: "eth0", vrid: 1, ip: "10.0.0.254", priority: 150}]);
  assert.match(r1("show run int eth0"), /\n vrrp 1 address 10\.0\.0\.254\n vrrp 1 priority 150\n/);
  b.advance?.(10);
  const brief = r2("show vrrp brief");
  assert.match(brief, /^Interface\s+Grp\s+Pri\s+Preempt\s+State\s+Master\s+Virtual IP\n/);
  assert.match(brief, /eth0\s+1\s+100\s+yes\s+backup\s+10\.0\.0\.1\s+10\.0\.0\.254/);
  assert.equal(r2("sh vrrp br"), brief);
  assert.deepEqual(JSON.parse(r2("show vrrp brief | json")), JSON.parse(r2("show vrrp | json")));
  assert.match(open(b, "R1")("show vrrp ?"), /brief/);
});

test("vrrp: no forms, settings typed before the address, and abbreviations", () => {
  const b = pair(), r = open(b, "R1");
  ok(r, "configure terminal", "interface eth0", "vrrp 1 ip 10.0.0.254", "vrrp 1 priority 150", "vrrp 1 i 2", "no vrrp 1 priority", "no vrrp 1 interval");
  assert.deepEqual(b.spec().nodes[0].vrrp, [{iface: "eth0", vrid: 1, ip: "10.0.0.254"}]);
  assert.match(r("no vrrp 1 ip 10.0.0.9"), /% /);
  ok(r, "no vrrp 1 ip 10.0.0.254");
  assert.equal(b.spec().nodes[0].vrrp, undefined);
  ok(r, "vrrp 1 ip 10.0.0.254", "no vrrp 1 ip");
  assert.equal(b.spec().nodes[0].vrrp, undefined);
  assert.match(r("vrrp 1 ?"), /\bip\b[^]*priority/);
});

function sshPair() {
  let at = 1000000;
  const b = engineBackend({format: "openpacketrouter.spec/1", name: "ssh", nodes: [
    {name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/24"}}, {name: "R2", kind: "router", ifaces: {eth0: "10.0.0.2/24"}}],
    links: [["R1:eth0", "R2:eth0"]]}, {now: () => at});
  const server = createSession(b, "R2", {mode: "priv"}), client = createSession(b, "R1", {mode: "priv"});
  const r2 = line => server.exec(line).output, r1 = line => client.exec(line).output;
  ok(r2, "configure terminal", "ip domain-name lab.test", "crypto key generate rsa modulus 2048", "username admin secret right", "line vty 0 4", "login local", "transport input ssh", "exit");
  return {b, r1, r2, client, wait: seconds => { at += seconds * 1000; }};
}

test("ip ssh authentication-retries limits the password attempts of one SSH sign-in", () => {
  for (const [limit, attempts, word] of [[null, 3, "three"], [1, 1, "one"], [2, 2, "two"], [0, 1, "one"], [5, 5, "five"]]) {
    const {r1, r2, client} = sshPair();
    if (limit !== null) ok(r2, `ip ssh authentication-retries ${limit}`);
    r1("ssh -l admin 10.0.0.2");
    for (let i = 1; i < attempts; i++) assert.match(r1("wrong"), /Try again/, `${limit}: attempt ${i}`);
    assert.match(r1("wrong"), new RegExp(`Sign-in stopped after ${word} incorrect attempts?\\.`), `limit ${limit}`);
    assert.equal(client.hiddenInput, false);
  }
});

test("ip ssh time-out closes a sign-in that takes too long", () => {
  const {r1, r2, wait, client} = sshPair();
  ok(r2, "ip ssh time-out 30");
  r1("ssh -l admin 10.0.0.2"); wait(29);
  assert.match(r1("right"), /Connected to R2/);
  ok(r1, "exit");
  r1("ssh -l admin 10.0.0.2"); wait(31);
  assert.match(r1("right"), /closed the connection: the sign-in took longer than 30 seconds/);
  assert.equal(client.hiddenInput, false);
  assert.match(r1("show clock"), /\d/);   // back at R1's own prompt
});

test("SSH limits are kept in the configuration, shown, pasted back, saved and removed", () => {
  const {b, r2} = sshPair();
  assert.match(r2("do show ip ssh"), /Sign-in: 3 password attempts, within 120 seconds/);
  ok(r2, "ip ssh time-out 60", "ip ssh authentication-retries 2");
  assert.match(r2("do show run"), /\nip ssh time-out 60\nip ssh authentication-retries 2\n/);
  assert.match(r2("do show ip ssh"), /Sign-in: 2 password attempts, within 60 seconds/);
  const json = JSON.parse(r2("do show ip ssh | json"));
  assert.deepEqual([json.timeout, json.retries], [60, 2]);
  ok(r2, "end", "write");
  const reopened = engineBackend(structuredClone(b.spec()));
  assert.match(open(reopened, "R2")("show run"), /ip ssh time-out 60\nip ssh authentication-retries 2/);
  ok(r2, "configure terminal", "ip ssh t 61", "ip ssh a 3");
  assert.match(r2("ip ssh ?"), /authentication-retries[^]*time-out[^]*version/);
  assert.match(r2("ip ssh time-out 121"), /% /);
  assert.match(r2("ip ssh authentication-retries 6"), /% /);
  ok(r2, "no ip ssh time-out", "no ip ssh authentication-retries 3");
  assert.doesNotMatch(r2("do show run"), /ip ssh (time|auth)/);
});

test("ip arp inspection validate: configuration, forms, paste-back, save and the statistics", () => {
  const b = engineBackend({format: "openpacketrouter.spec/1", name: "dai", nodes: [{name: "SW", kind: "switch"},
    {name: "PC1", kind: "host", ifaces: {eth0: "10.0.0.11/24"}}, {name: "PC2", kind: "host", ifaces: {eth0: "10.0.0.12/24"}}],
    links: [["PC1:eth0", "SW:p1"], ["PC2:eth0", "SW:p2"]]});
  const r = open(b, "SW");
  ok(r, "configure terminal", "ip dhcp snooping", "ip arp inspection vlan 1", "ip arp inspection validate src-mac dst-mac ip");
  assert.match(r("do show run"), /\nip arp inspection validate src-mac dst-mac ip\n/);
  assert.deepEqual(b.spec().nodes[0].dhcpSnooping.arpInspection.validate, ["src-mac", "dst-mac", "ip"]);
  assert.match(r("do show ip arp inspection"), /Also checked \(ip arp inspection validate\): src-mac, dst-mac, ip\nVLAN\s+Source MAC drops\s+Destination MAC drops\s+IP address drops\n1\s+0\s+0\s+0/);
  // each line replaces the last, in any order
  ok(r, "ip arp inspection validate ip src-mac");
  assert.match(r("do show run"), /\nip arp inspection validate src-mac ip\n/);
  ok(r, "ip arp ins val dst");
  assert.match(r("do show run"), /\nip arp inspection validate dst-mac\n/);
  assert.match(r("ip arp inspection validate ?"), /dst-mac[^]*ip[^]*src-mac/);
  ok(r, "ip arp inspection validate src-mac ip", "no ip arp inspection validate ip");
  assert.match(r("do show run"), /\nip arp inspection validate src-mac\n/);
  const pasted = r("do show run");
  ok(r, "end", "write");
  assert.match(open(engineBackend(structuredClone(b.spec())), "SW")("show run"), /ip arp inspection validate src-mac\n/);
  ok(r, "configure terminal", ...pasted.split("\n").filter(l => l && l !== "end" && !l.startsWith("!")), "end");
  assert.equal(r("show run"), pasted);
  ok(r, "configure terminal", "no ip arp inspection validate");
  assert.doesNotMatch(r("do show run"), /validate/);
  assert.doesNotMatch(r("do show ip arp inspection"), /Also checked/);
});

test("show crypto key mypubkey rsa names the key, or says there is none", () => {
  const b = net(), r = open(b, "R1"), s = open(b, "S1");
  assert.match(r("show crypto key mypubkey rsa"), /^No RSA key pair\. Make one with crypto key generate rsa\.$/);
  ok(r, "configure terminal", "hostname Edge", "ip domain-name lab.test", "crypto key generate rsa modulus 1024", "end");
  const shown = r("show crypto key mypubkey rsa");
  assert.match(shown, /Key name: Edge\.lab\.test\nUsage: General Purpose Key\nModulus: 1024 bits\n/);
  assert.equal(r("sh cry k my r"), shown);
  assert.deepEqual(JSON.parse(r("show crypto key mypubkey rsa | json")), {name: "Edge.lab.test", modulus: 1024});
  assert.match(r("show crypto key ?"), /mypubkey/);
  assert.match(s("show crypto key mypubkey rsa"), /^No RSA key pair/);
});

test("show controllers takes a serial port typed as two words", () => {
  const r = open(net(), "R1"), one = r("show controllers s0/1/0");
  assert.match(one, /serial|Serial|0\/1\/0/);
  for (const line of ["show controllers serial 0/1/0", "sh controllers se 0/1/0", "show cont serial 0/1/0"]) assert.equal(r(line), one, line);
});

const stick = () => engineBackend({format: "openpacketrouter.spec/1", name: "stick", nodes: [
  {name: "R1", kind: "router", ifaces: {eth0: null, "eth0.10": "10.0.10.1/24", "eth0.30": "10.0.30.1/24"}, subifVlan: {"eth0.10": 30, "eth0.30": 10}},
  {name: "S1", kind: "switch", vlans: {p1: {trunk: [10, 30]}, p2: {access: 10}, p3: {access: 30}}},
  {name: "PC10", kind: "host", ifaces: {eth0: "10.0.10.10/24"}, gw: "10.0.10.1"}, {name: "PC30", kind: "host", ifaces: {eth0: "10.0.30.10/24"}, gw: "10.0.30.1"}],
  links: [["R1:eth0", "S1:p1"], ["PC10:eth0", "S1:p2"], ["PC30:eth0", "S1:p3"]]});
const ping = (b, device, to) => open(b, device)(`ping ${to}`);
const LOST = /, 0 answered/;

test("no encapsulation dot1q: swapped VLANs can be taken off and typed again", () => {
  const b = stick(), r = open(b, "R1");
  assert.match(ping(b, "PC10", "10.0.30.10"), LOST);
  ok(r, "configure terminal", "interface eth0.10");
  assert.match(r("no encapsulation dot1q 99"), /% .*VLAN 30/);
  ok(r, "no encapsulation dot1Q", "interface eth0.30", "no encap dot1q 10");
  assert.match(r("do show run"), /interface eth0\.10\n no encapsulation dot1q\n ip address/);
  assert.match(r("do show interfaces eth0.10"), /no encapsulation dot1q: carries no traffic/);
  assert.match(ping(b, "PC10", "10.0.10.1"), LOST);
  ok(r, "interface eth0.10", "encapsulation dot1q 10", "interface eth0.30", "encapsulation dot1q 30", "end");
  assert.doesNotMatch(ping(b, "PC10", "10.0.30.10"), LOST);
  assert.equal(b.spec().nodes[0].subifVlan, undefined);
});

test("no encapsulation dot1q is kept: paste-back, save and reopen, and help", () => {
  const b = stick(), r = open(b, "R1");
  ok(r, "configure terminal", "interface eth0.10", "no encapsulation dot1q");
  assert.match(r("no encapsulation ?"), /dot1q/);
  ok(r, "end");
  const shown = r("show run");
  ok(r, "configure terminal", ...shown.split("\n").filter(l => l && l !== "end" && !l.startsWith("!")), "end", "write");
  assert.equal(r("show run"), shown);
  assert.equal(b.spec().nodes[0].subifVlan["eth0.10"], 0);
  const reopened = engineBackend(structuredClone(b.spec()));
  assert.match(open(reopened, "R1")("show run"), /interface eth0\.10\n no encapsulation dot1q\n/);
  assert.match(ping(reopened, "PC10", "10.0.10.1"), LOST);
});

test("configure alone enters global configuration, and a trunk takes encapsulation dot1q", () => {
  const b = net();
  const s = createSession(b, "L3", {mode: "priv"}), r = line => s.exec(line).output;
  ok(r, "configure");
  assert.match(s.prompt(), /\(config\)#/);
  ok(r, "interface g1/0/2", "switchport trunk encapsulation dot1q", "sw tr enc dot", "no switchport trunk encapsulation dot1q", "switchport mode trunk");
  assert.match(r("switchport trunk ?"), /encapsulation/);
  assert.match(r("switchport trunk encapsulation isl"), /% /);
  ok(r, "end");
  assert.match(r("show run int g1/0/2"), /switchport mode trunk/);
  assert.match(r("configure ?"), /terminal/);
});

test("shortened words that meant one command before VRRP gained brief and priority forms still do", () => {
  const b = net();
  for (const device of ["S1", "L3"]) for (const mode of ["priv", "user"]) {
    const s = createSession(b, device, {mode});
    for (const line of ["sh v br", "show v brief", "sh v bri"]) assert.equal(s.exec(line).output, s.exec("show vlan brief").output, `${device} ${mode} ${line}`);
    assert.equal(s.exec("sh v br ?").output, s.exec("show vlan brief ?").output);   // help agrees with what the line runs
    if (device === "L3") ok(line => s.exec(line).output, "sh vr br", "show vrr");
    else for (const line of ["sh vr br", "show vrr"]) assert.match(s.exec(line).output, /layer 2 only/);
  }
  assert.match(open(b, "S1")("sh v br"), /VLAN/);
  const r = pair(), r1 = open(r, "R1");
  ok(r1, "configure terminal", "interface eth0", "vrrp 1 ip 10.0.0.254", "vrrp 1 priority 150");
  for (const word of ["p", "pr"]) {
    ok(r1, `no vrrp 1 ${word}`);
    assert.deepEqual([r.spec().nodes[0].vrrp[0].priority, r.spec().nodes[0].vrrp[0].preempt], [150, false], word);
    ok(r1, "vrrp 1 preempt");
  }
  ok(r1, "no vrrp 1 pri");
  assert.equal(r.spec().nodes[0].vrrp[0].priority, undefined);
});

for (const render of [linuxCommands, uciCommands, frrConfig]) test(render.name + " omits a subinterface without a tag", () => {
  const b = pair(), r = open(b, "R1");
  ok(r, "configure", "ipv6 unicast-routing", "interface eth0.10", "encapsulation dot1q 30", "ip address 10.0.30.1/24", "ipv6 address 2001:db8:30::1/64", "vrrp 1 ip 10.0.30.254");
  const output = () => {
    const result = render(b.getConfig("R1"), {kind: "router"});
    return Array.isArray(result) ? result.join("\n") : result;
  };
  if (render === linuxCommands) {
    assert.match(output(), /name eth0\.10 type vlan id 30/);
    assert.match(output(), /radvd/);
    assert.match(output(), /keepalived/);
  }
  if (render === uciCommands) assert.match(output(), /network.eth0_10.device='eth0.30'/);
  ok(r, "no encapsulation dot1q");
  const text = output();
  assert.match(text, /^[#!] .*eth0\.10.*left out/m);
  assert.doesNotMatch(text.replace(/^[#!].*$/gm, ""), /eth0[._]10|10\.0\.30\.|2001:db8:30/);
  assert.match(text, /10\.0\.0\.1/);
  ok(r, "encapsulation dot1q 30");
  assert.match(output(), /10\.0\.30\.1/);
});

test("trunk encapsulation is offered only on Layer 3 switch ports", () => {
  const b = net();
  for (const [name, port] of [["S1", "f0/1"], ["L3", "vlan 1"]]) {
    const r = open(b, name);
    ok(r, "configure", "interface " + port);
    for (const prefix of ["", "no "]) {
      assert.match(r(prefix + "switchport trunk encapsulation dot1q"), /% .*trunk/i);
      assert.doesNotMatch(r(prefix + "switchport trunk ?"), /encapsulation/);
    }
  }
});

test("banner lines cannot supply an interface block", () => {
  const r = open(net(), "R1");
  ok(r, "configure", "banner motd #", "interface Loopback7", "private", "#", "end");
  assert.match(r("show run int lo7"), /has no interface/);
});

for (const setting of ["priority 7", "interval 2"]) test("no ghost VRRP group after removing " + setting, () => {
  const b = pair(), r = open(b, "R1");
  ok(r, "configure", "interface eth0", "vrrp 3 " + setting, "no vrrp 3 " + setting.split(" ")[0]);
  assert.equal(b.spec().nodes[0].vrrp?.length ?? 0, 0);
  assert.doesNotMatch(r("do show vrrp brief"), /eth0/);
});

test("reference distinguishes trunk tagging, VLAN removal and VRRP resets", () => {
  const ref = readFileSync(new URL("../../docs/cli-reference.md", import.meta.url), "utf8");
  assert.match(ref, /\x60switchport trunk encapsulation dot1q\x60 .*only.*802\.1Q/i);
  assert.doesNotMatch(ref, /\x60no encapsulation dot1q.*HDLC|\x60no vrrp GROUP \w+.*Leave the group/i);
});

test("help keeps both possible keywords and explains removal", () => {
  const r = open(pair(), "R1");
  ok(r, "configure", "interface eth0");
  assert.match(r("no vrrp 1 p ?"), /preempt.*priority/);
  assert.doesNotMatch(r("no ?"), /HDLC|Leave the group and/);
  assert.match(r("no encapsulation ?"), /dot1q.*remove/i);
  assert.match(r("vrrp 1 p"), /Ambiguous/);
});


test("do sh v br lists VLANs on every switch model", () => {
  for (const model of models.modelNames("switch")) {
    const b = engineBackend({...spec(), nodes: [{name: "SW", kind: "switch", model}], links: []});
    const r = open(b, "SW"), expected = r("show vlan brief");
    assert.match(expected, /VLAN/);
    ok(r, "configure");
    assert.equal(r("do sh v br"), expected, model);
  }
});

test("a banner cannot override the untouched VLAN 1", () => {
  const r = open(net(), "S1");
  ok(r, "configure", "banner motd #", "interface vlan1", "private", "#", "end");
  assert.equal(r("show run int vlan 1"), "interface vlan1\n shutdown\nend");
});
