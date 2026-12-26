// Renderers for real systems, and the OpenConfig export.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import {spawnSync} from "node:child_process";
import path from "node:path";
import {model as M} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {linuxCommands} from "../src/backends/linux.js";
import {frrConfig} from "../src/backends/frr.js";
import {uciCommands, uciNotRendered} from "../src/backends/openwrt.js";
import {ROOT} from "./helpers.js";

const spec = p => JSON.parse(fs.readFileSync(path.join(ROOT, p), "utf8"));
const render = (file, dev, fn) => { const b = engineBackend(spec(file)); return fn(b.getConfig(dev), {kind: b.kind(dev), ports: b.ports(dev)}); };

test("linux: a router gets forwarding, addresses and routes", () => {
  const out = render("validate/l3/fti-routed.json", "R-NOC", linuxCommands);
  assert.equal(out[0], "sys" + "ctl -w net.ipv4.ip_forward=1");
  assert.ok(out.includes("ip addr add 10.0.0.1/24 dev lan"), out.join("\n"));
  assert.ok(out.some(l => /^ip route add (default|\d+\.\d+\.\d+\.\d+\/\d+) via /.test(l)), out.join("\n"));
});

test("linux: a spanning-tree switch matches the validator's bridge settings", () => {
  const s = spec("validate/l2/stp-ring.json"), sw = s.nodes.find(n => n.kind === "switch");
  const out = render("validate/l2/stp-ring.json", sw.name, linuxCommands);
  assert.match(out[0], new RegExp(`^ip link add br0 type bridge stp_state 1 priority ${sw.stp.priority ?? 32768} hello_time ${sw.stp.hello * 100} max_age ${sw.stp.maxAge * 100} forward_delay ${sw.stp.forwardDelay * 100}$`));
  assert.ok(out.includes(`ip link set br0 address ${sw.stp.mac}`));
});

test("linux: VLAN ports become bridge vlan entries", () => {
  const s = spec("validate/l2/vlan-native.json"), sw = s.nodes.find(n => n.kind === "switch" && n.vlans);
  const out = render("validate/l2/vlan-native.json", sw.name, linuxCommands).join("\n");
  assert.match(out, /vlan_filtering 1/);
  for (const [p, c] of Object.entries(sw.vlans)) {
    if (c.access) assert.match(out, new RegExp(`bridge vlan add dev ${p} vid ${c.access} pvid untagged`));
    if (c.native !== undefined) assert.match(out, new RegExp(`bridge vlan add dev ${p} vid ${c.native} pvid untagged`));
  }
});

test("linux: shaping and the DHCP relay", () => {
  assert.match(render("examples/bottleneck/spec.json", spec("examples/bottleneck/spec.json").links.find(l => l[3])[0].split(":")[0], linuxCommands).join("\n"), /tc qdisc add dev \S+ root tbf rate \S+ burst \d+ limit \d+/);
  assert.match(render("examples/dhcp-relay/spec.json", "R1", linuxCommands).join("\n"), /--dhcp-relay=10\.1\.0\.1,10\.0\.0\.1/);
});

test("frr and openwrt stubs render addresses and static routes", () => {
  const f = render("validate/l3/fti-routed.json", "R-NOC", frrConfig);
  assert.match(f, /^hostname R-NOC/); assert.match(f, /interface lan\n ip address 10\.0\.0\.1\/24/); assert.match(f, /\nip route /);
  const u = render("validate/l3/fti-routed.json", "R-NOC", uciCommands);
  assert.ok(u.includes("set network.lan.ipaddr='10.0.0.1'") && u.includes("set network.lan.netmask='255.255.255.0'"), u.join("\n"));
  assert.equal(u[u.length - 1], "commit network");
});

test("OpenConfig export uses lists with their key leaves", () => {
  const oc = M.toOpenConfig(engineBackend(spec("validate/l3/fti-routed.json")).getConfig("R-NOC"));
  const ifs = oc["openconfig-interfaces:interfaces"].interface;
  assert.ok(Array.isArray(ifs) && ifs.some(i => i.name === "lan"));
  const lan = ifs.find(i => i.name === "lan");
  assert.equal(lan.subinterfaces.subinterface[0].index, 0);
  assert.deepEqual(lan.subinterfaces.subinterface[0].ipv4.addresses.address[0].config, {ip: "10.0.0.1", "prefix-length": 24});
  const ni = oc["openconfig-network-instance:network-instances"]["network-instance"][0];
  assert.equal(ni.name, "default");
  assert.ok(Array.isArray(ni.protocols.protocol[0]["static-routes"].static));
});

test("linux: every spanning-tree port gets the engine's cost (19 unless set)", () => {
  const s = spec("validate/l2/stp-tiebreak.json"), sw = s.nodes.find(n => n.kind === "switch" && n.stp);
  const b = engineBackend(s), out = linuxCommands(b.getConfig(sw.name), {kind: "switch", ports: b.ports(sw.name)});
  for (const p of b.ports(sw.name)) assert.ok(out.includes(`ip link set ${p} type bridge_slave cost ${(sw.stp.cost || {})[p] ?? 19}`), `${p}\n${out.join("\n")}`);
});

test("linux: --lab-parity adds the validators' settings (no IPv6, no redirects, no ICMP rate limit, no rp_filter)", () => {
  const b = engineBackend(spec("validate/l3/fti-routed.json"));
  const plain = linuxCommands(b.getConfig("R-NOC"), {kind: "router", ports: b.ports("R-NOC")});
  const lab = linuxCommands(b.getConfig("R-NOC"), {kind: "router", ports: b.ports("R-NOC"), labParity: true}).join("\n");
  assert.ok(!plain.some(l => l.includes("disable_ipv6")));
  for (const k of ["net.ipv6.conf.all.disable_ipv6=1", "net.ipv4.conf.all.send_redirects=0", "net.ipv4.icmp_ratelimit=0", "net.ipv4.conf.all.rp_filter=0",
    "net.ipv6.conf.lan.disable_ipv6=1", "net.ipv4.conf.lan.rp_filter=0"]) assert.ok(lab.includes(k), k);
});

test("openwrt renders IPv6 addresses and static routes", () => {
  const s = spec("validate/l3/fti-routed.json"), b = engineBackend(s);
  const node = s.nodes.find(n => n.name === "R-NOC"); node.ifaces6 = {lan: "2001:db8:1::1/64"}; node.routes6 = [["2001:db8:2::/64", "2001:db8:1::2"], ["2001:db8:2::/64", "2001:db8:1::3", 200]];
  const u = uciCommands(engineBackend(s).getConfig("R-NOC"), {ports: engineBackend(s).ports("R-NOC")});
  assert.ok(u.includes("add_list network.lan.ip6addr='2001:db8:1::1/64'"), u.join("\n"));
  assert.ok(u.includes("set network.route6_0.target='2001:db8:2::/64'") && u.includes("set network.route6_0.gateway='2001:db8:1::2'"), u.join("\n"));
  assert.ok(u.includes("set network.route6_1.metric='200'") && !u.some(x => x.startsWith("set network.route6_0.metric")), u.join("\n"));   // the backup route stays a backup
});

test("openwrt renders switch VLANs as a bridge with bridge-vlan sections", () => {
  const s = spec("examples/vlans/spec.json"), b = engineBackend(s), name = s.nodes.find(n => n.kind === "switch").name;
  const u = uciCommands(b.getConfig(name), {ports: b.ports(name)}).join("\n");
  assert.match(u, /set network\.br0\.type='bridge'/);
  assert.match(u, /set network\.bvlan10=bridge-vlan[\s\S]*add_list network\.bvlan10\.ports='p1:u\*'[\s\S]*add_list network\.bvlan10\.ports='trunk:t'/);
});

test("openwrt: a trunk with no allowed list carries every VLAN, with VLAN 1 untagged unless another native VLAN is set", () => {
  const b = engineBackend({version: 1, nodes: [{name: "SW", kind: "switch", vlans: {a: {trunk: "all"}, b: {mode: "trunk"}, c: {mode: "trunk", native: 99}, d: {trunk: [10, 20]}}},
    ...["A", "B", "C", "D"].map((name, i) => ({name, kind: "host", ifaces: {eth0: `10.0.0.${i + 1}/24`}}))], links: [["A:eth0", "SW:a"], ["B:eth0", "SW:b"], ["C:eth0", "SW:c"], ["D:eth0", "SW:d"]]});
  const u = uciCommands(b.getConfig("SW"), {ports: b.ports("SW")});
  const vlan = v => u.filter(l => l.startsWith(`add_list network.bvlan${v}.ports=`)).map(l => l.split("'")[1]).sort();
  assert.deepEqual(vlan(1), ["a:u*", "b:u*", "c:t"]);
  assert.deepEqual(vlan(99), ["a:t", "b:t", "c:u*"]);
  assert.deepEqual(vlan(10), ["a:t", "b:t", "c:t", "d:t"]);
  assert.deepEqual(vlan(4094), ["a:t", "b:t", "c:t"]);
});

test("openwrt renders a DHCP pool on a local subnet as a dhcp section, and skips a relayed remote pool", () => {
  const b = engineBackend(spec("examples/dhcp-relay/spec.json"));
  const u = uciCommands(b.getConfig("DHCP"), {ports: b.ports("DHCP")}).join("\n");
  assert.match(u, /set dhcp\.pool0\.interface='eth0'/);
  assert.match(u, /set dhcp\.pool0\.start='100'/);
  assert.match(u, /set dhcp\.pool0\.limit='11'/);
  assert.match(u, /set dhcp\.pool0\.leasetime='3600s'/);
  assert.doesNotMatch(u, /pool1/);
  assert.match(u, /commit dhcp/);
});

test("openwrt renders NAT as firewall zones, masquerade and static redirects", () => {
  const b = engineBackend(spec("examples/nat-lab/spec.json"));
  const u = uciCommands(b.getConfig("R"), {ports: b.ports("R")}).join("\n");
  assert.match(u, /add_list firewall\.lan\.network='eth0'/);
  assert.match(u, /add_list firewall\.wan\.network='eth1'/);
  assert.match(u, /set firewall\.wan\.masq='1'/);
  assert.match(u, /add_list firewall\.wan\.masq_src='10\.1\.0\.0\/24'/);
  assert.match(u, /set firewall\.static1\.src_dip='203\.0\.113\.1'/);
  assert.match(u, /set firewall\.static1\.dest_ip='10\.1\.0\.20'/);
  assert.match(u, /set firewall\.static1\.proto='tcp'/);
  assert.match(u, /set firewall\.static1\.src_dport='8080'/);
  assert.match(u, /set firewall\.static1\.dest_port='80'/);
  assert.match(u, /set firewall\.static0\.dest_ip='10\.1\.0\.10'/);
  assert.match(u, /set firewall\.static0\.proto='all'/);
  assert.match(u, /commit firewall/);
});

test("openwrt renders NAT chosen by an access list when the list only names networks and exceptions, and says so when it says more", () => {
  const lab = spec("examples/ensa-16-ipsec-faults/spec.json");
  const out = rules => {
    const s = structuredClone(lab), n = s.nodes.find(x => x.name === "BRANCH");
    if (rules) n.acl.lists["101"] = rules;
    const b = engineBackend(s), opts = {kind: "router", ports: b.ports("BRANCH")};
    return {masq: uciCommands(b.getConfig("BRANCH"), opts).filter(l => l.includes("masq")), skipped: uciNotRendered(b.getConfig("BRANCH"), opts).map(x => x.what)};
  };
  const from = "10.16.2.0/24", to = "10.16.1.0/24", on = "set firewall.wan.masq='1'";
  assert.deepEqual(out().masq, [on, `add_list firewall.wan.masq_src='${from}'`, `add_list firewall.wan.masq_dest='!${to}'`]);
  assert.ok(!out().skipped.includes("ACL-selected NAT overload"));
  assert.ok(out().skipped.includes("IPsec VPNs"), "the VPN is not carried over, and that is said");
  assert.deepEqual(out([{action: "permit", src: from}, {action: "permit", src: to}]).masq, [on, `add_list firewall.wan.masq_src='${from}'`, `add_list firewall.wan.masq_src='${to}'`]);
  for (const rules of [[{action: "deny", src: from}], [{action: "deny", src: to, dst: from}, {action: "permit", src: from}], [{action: "permit", src: from, dst: to}],
    [{action: "permit", proto: "tcp", src: from}], [{action: "permit", src: from}, {action: "deny", src: from, dst: to}, {action: "permit", src: to}]]) {
    assert.deepEqual(out(rules).masq, [], JSON.stringify(rules));
    assert.ok(out(rules).skipped.includes("ACL-selected NAT overload"), JSON.stringify(rules));
  }
  const nat = change => {
    const s = structuredClone(lab), n = s.nodes.find(x => x.name === "BRANCH"); change(n.nat);
    const b = engineBackend(s), opts = {kind: "router", ports: b.ports("BRANCH")}, model = b.getConfig("BRANCH");
    return {masq: uciCommands(model, opts).filter(l => l.includes("masq")).length, skipped: uciNotRendered(model, opts).map(x => x.what)};
  };
  const pool = nat(n => { n.pools = {P: {start: "203.0.113.50", end: "203.0.113.52", prefix: 24}}; n.dynamic = [{acl: "101", pool: "P"}]; });
  assert.ok(pool.skipped.includes("NAT to a pool of addresses"), pool.skipped.join());
  const inside = nat(n => { n.overload.interface = "GigabitEthernet0/0"; });
  assert.equal(inside.masq, 0, "tied to an interface that is not the outside one");
  assert.ok(inside.skipped.includes("ACL-selected NAT overload"));
});

test("openwrt renders router advertisements as odhcpd's ra server and SLAAC hosts as advertisement-only dhcpv6; lifetimes UCI lacks are named", () => {
  const b = engineBackend(spec("validate/ipv6/ipv6-ra.json"));
  const r = uciCommands(b.getConfig("R"), {ports: b.ports("R")});
  for (const l of ["set dhcp.ra_eth0=dhcp", "set dhcp.ra_eth0.interface='eth0'", "set dhcp.ra_eth0.ra='server'", "set dhcp.ra_eth0.ra_lifetime='1800'",
    "set dhcp.ra_eth0.ra_maxinterval='600'", "set dhcp.ra_eth0.ra_mininterval='200'", "set dhcp.ra_eth0.dhcpv4='disabled'", "commit dhcp"]) assert.ok(r.includes(l), l + "\n" + r.join("\n"));
  assert.ok(!r.some(l => /\.ignore=/.test(l)), "`ignore` would stop the port's DHCP pools too");
  const h = uciCommands(b.getConfig("A"), {ports: b.ports("A")});
  for (const l of ["set network.eth0.proto='dhcpv6'", "set network.eth0.reqaddress='none'", "set network.eth0.reqprefix='no'"]) assert.ok(h.includes(l), l + "\n" + h.join("\n"));
});

test("linux: a device with IPv6 renders addresses (nodad under lab parity), routes, forwarding and the IPv6 pins; IPv4-only devices still switch IPv6 off", () => {
  const b = engineBackend(spec("validate/ipv6/ipv6-lab.json"));
  const r = linuxCommands(b.getConfig("R"), {kind: "router", ports: b.ports("R"), labParity: true}).join("\n");
  assert.match(r, /ip -6 addr add 2001:db8:1::1\/64 dev eth0$/m);   // ipv6-lab's devices have `dad`: the address is probed
  assert.match(r, /sysctl -w net\.ipv6\.conf\.eth0\.accept_dad=1/);
  assert.match(r, /sysctl -w net\.ipv6\.conf\.all\.accept_dad=1/);
  assert.match(r, /sysctl -w net\.ipv6\.conf\.all\.forwarding=1/);
  assert.match(r, /nft add rule ip6 opr_quiet out icmpv6 type/);
  assert.doesNotMatch(r, /disable_ipv6/);
  const h = linuxCommands(b.getConfig("A"), {kind: "host", ports: b.ports("A")}).join("\n");
  assert.match(h, /ip -6 addr add 2001:db8:1::a\/64 dev eth0$/m);
  assert.match(h, /ip -6 route add default via 2001:db8:1::1/);
  assert.doesNotMatch(h, /nodad|nft/);
});

test("linux: without `dad`, lab parity adds the address with nodad and turns detection off", () => {
  const sp = JSON.parse(JSON.stringify(spec("validate/ipv6/ipv6-lab.json")));
  for (const n of sp.nodes) delete n.dad;
  const b = engineBackend(sp);
  const r = linuxCommands(b.getConfig("R"), {kind: "router", ports: b.ports("R"), labParity: true}).join("\n");
  assert.match(r, /ip -6 addr add 2001:db8:1::1\/64 dev eth0 nodad/);
  assert.match(r, /sysctl -w net\.ipv6\.conf\.eth0\.accept_dad=0/);
});

test("openwrt gives a one-to-one static NAT host its own outside address for its own traffic, as the simulator does", () => {
  const b = engineBackend(spec("examples/nat-lab/spec.json"));
  const u = uciCommands(b.getConfig("R"), {ports: b.ports("R")});
  const section = u.filter(l => l.startsWith("set firewall.source0"));
  assert.deepEqual(section, ["set firewall.source0=nat", "set firewall.source0.target='SNAT'", "set firewall.source0.src='wan'", "set firewall.source0.proto='all'",
    "set firewall.source0.src_ip='10.1.0.10'", "set firewall.source0.snat_ip='203.0.113.10'"]);
  assert.equal(u.filter(l => /=nat$/.test(l)).length, 1, "a port forward takes no source rule: the simulator translates that host's own connections like any other's");
});

test("--render linux says that IPsec and GRE are left out", () => {
  const network = {version: 1, nodes: [{name: "R", kind: "router", ifaces: {eth0: "198.51.100.1/24", Tunnel0: "10.0.0.1/30"},
    tunnels: {Tunnel0: {source: "eth0", destination: "198.51.100.2", protection: "P"}}, crypto: {transformSets: {T: {encryption: "aes", integrity: "sha"}}, profiles: {P: {transformSet: "T"}}}}], links: []};
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "opr-render-")), "vpn.json");
  fs.writeFileSync(file, JSON.stringify(network));
  const run = spawnSync(process.execPath, [path.join(ROOT, "cli/bin/opr-cli.mjs"), file, "R", "--render", "linux"], {encoding: "utf8"});
  fs.rmSync(path.dirname(file), {recursive: true});
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stderr, /--render linux: not rendered: IPsec VPNs$/m);
  assert.match(run.stderr, /--render linux: not rendered: GRE tunnels$/m);
});

test("linux: a native VLAN that is not allowed is left off the trunk", () => {
  const out = render("validate/l2/vlan-native-pruned.json", "SW1", linuxCommands).join("\n");
  assert.match(out, /bridge vlan add dev tr0 vid 10\b/);
  assert.doesNotMatch(out, /bridge vlan add dev tr0 vid 5\b/);
});
