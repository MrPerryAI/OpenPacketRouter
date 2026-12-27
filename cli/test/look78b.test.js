// Faults found by playing the built-in labs.
import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

export const lab = id => JSON.parse(fs.readFileSync(new URL(`../../examples/${id}/spec.json`, import.meta.url)));
export const shell = (b, device) => {
  const s = createSession(b, device);
  return line => { const out = s.exec(line).output; assert.ok(!/^% (Invalid|Incomplete|Ambiguous)/m.test(out) && !out.startsWith("%"), `${device}: ${line}: ${out}`); return out; };
};

test("a DHCP range that shrinks below the leases in use never shows fewer than 0 free addresses", () => {
  const b = engineBackend(lab("dhcp-two-lans"));
  b.network().run(30);
  const name = lab("dhcp-two-lans").nodes.find(n => n.services?.dhcp?.pools || n.services?.dhcp).name, r = shell(b, name);
  r("enable"); r("configure terminal"); r("ip dhcp pool LAB"); r("range 192.168.20.100 192.168.20.100"); r("end");
  const out = r("show ip dhcp pool");
  assert.match(out, /1 in the range, 2 leased, 0 free/);
  assert.doesNotMatch(out, /-\d+ free/);
});

export const guide = id => fs.readFileSync(new URL(`../../docs/labs/${id}.md`, import.meta.url), "utf8");

test("router on a stick: the guide says what E and A really see across VLAN 30", () => {
  const b = engineBackend(lab("intervlan-roas"));
  assert.match(shell(b, "E")("ping 10.0.10.11"), /No answer/);
  assert.match(shell(b, "A")("ping 10.0.30.23"), /unreachable/i);
  assert.match(guide("intervlan-roas"), /E \(VLAN 30\)[^.\n]*"No answer"[^\n]*A[^\n]*"net unreachable"/);
});

test("a restart after erase startup-config does not claim a saved configuration", () => {
  const b = engineBackend(lab("tftp-backup")), name = lab("tftp-backup").nodes.find(n => n.kind === "router").name, r = shell(b, name);
  const restart = () => { r("reload"); if (b.pending) r(""); };
  r("enable"); r("write memory");
  b.reload(name);
  assert.match(r("enable") + r("show logging"), /System restarted with the saved configuration/);
  r("erase startup-config");
  b.reload(name);
  const s = createSession(b, name);
  s.exec("no"); s.exec("enable");
  const log = s.exec("show logging").output;
  assert.match(log, /System restarted with no saved configuration/);
});

test("router ospf: `no network ... area N` removes what the same line with `network` added, and only in that area", () => {
  const b = engineBackend(lab("ospf-areas")), r = shell(b, "R5"), s = createSession(b, "R5");
  r("enable"); r("configure terminal"); r("router ospf 1");
  const running = () => { const q = shell(b, "R5"); q("enable"); return q("show running-config"); };
  for (const [what, shown] of [["10.0.0.0/8", /network 10\.0\.0\.0 0\.255\.255\.255 area 3/], ["interface eth0", /network interface eth0 area 3/]]) {
    r(`network ${what} area 3`);
    assert.match(running(), shown);
    s.exec("enable"); s.exec("configure terminal"); s.exec("router ospf 1");
    assert.match(s.exec(`no network ${what} area 2`).output, /^% No matching OSPF network in that area/);
    assert.match(running(), shown);
    r(`no network ${what} area 3`);
    assert.doesNotMatch(running(), shown);
  }
});

test("a ping into a broadcast storm ends as a timeout after a bounded amount of work", () => {
  const b = engineBackend(lab("loop-no-stp")), pc = createSession(b, "PC1");
  const net = b.network(), before = net.events;
  assert.match(pc.exec("ping 10.0.0.2").output, /No answer \(timeout\)/);
  assert.ok(net.events - before <= 250000, `${net.events - before} events`);
  assert.match(pc.exec("traceroute 10.0.0.2").output, /too busy/);
  assert.equal(Object.hasOwn(net, "run"), false, "the network's own run is back");
});

test("a port BPDU guard shut shows err-disabled, under classic spanning tree too, until its link goes down and up", () => {
  const b = engineBackend(lab("stp-guards")), r = shell(b, "SW1");
  r("enable"); b.network().run(30);
  assert.match(r("show interfaces status"), /^p2\s+.*err-disabled/m);
  assert.match(r("show interfaces status err-disabled"), /p2\s+.*bpduguard/);
  r("configure terminal"); r("interface p2"); r("shutdown"); r("end");
  assert.match(r("show interfaces status"), /^p2\s+.*disabled/m);
  assert.doesNotMatch(r("show interfaces status"), /^p2\s+.*err-disabled/m);
  r("configure terminal"); r("interface p2"); r("no spanning-tree bpduguard"); r("no shutdown"); r("end");
  b.network().run(b.network().time + 40);
  assert.match(r("show interfaces status"), /^p2\s+.* connected/m);
});

const enter = (b, device, ...lines) => { const r = shell(b, device); return lines.map(r).join("\n"); };
const later = (b, seconds) => b.network().run(b.network().time + seconds);   // the network is asked again: a change can replace it

test("rapid spanning tree: the classic comparison in the guide changes all three switches, and then a port waits", () => {
  const b = engineBackend(lab("rstp-fast-failover"));
  later(b, 10);
  for (const d of ["SW1", "SW2", "SW3"]) enter(b, d, "enable", "configure terminal", "spanning-tree mode stp", "end");
  later(b, 60);
  b.network().setLink("SW1:p2", false);
  assert.match(enter(b, "SW3", "enable", "show spanning-tree"), /^p2\s+root\s+listening/m);
  later(b, 40);
  assert.match(enter(b, "SW3", "enable", "show spanning-tree"), /^p2\s+root\s+forwarding/m);
  assert.match(guide("rstp-fast-failover"), /all three switches[^\n]*`spanning-tree mode stp`[^\n]*`p2` on SW3/);
  assert.match(guide("rstp-fast-failover"), /Flags/);
});

test("per-VLAN spanning tree: the guide gives the command, not the network-file text", () => {
  const b = engineBackend(lab("pvst-load-sharing"));
  enter(b, "SW3", "enable", "configure terminal", "spanning-tree mode rapid-pvst", "end");
  assert.match(guide("pvst-load-sharing"), /`spanning-tree mode rapid-pvst`/);
  assert.doesNotMatch(guide("pvst-load-sharing"), /"mode":/);
});

test("spanning tree guards: the guide says what show spanning-tree prints for the guarded ports", () => {
  const b = engineBackend(lab("stp-guards"));
  later(b, 60);
  const out = enter(b, "SW1", "enable", "show spanning-tree");
  assert.match(out, /^p1\s+designated\s+BKN\* \*ROOT_Inc/m);
  assert.match(out, /^p2\s+disabled\s+disabled/m);
  assert.match(guide("stp-guards"), /`show spanning-tree`: `p1` shows `BKN\* \*ROOT_Inc`/);
});

test("storm control: the burst the guide tells the student to send again is counted", () => {
  const b = engineBackend(lab("storm-control"));
  later(b, 5);
  const burst = (seconds = 2) => { enter(b, "A", "traffic 255.255.255.255 rate 80kbit size 100", `wait ${seconds}`, "no traffic"); return /^p1\s+broadcast\s+\S+\s+\d+ bytes\s+(\d+)\s+(\d+)/m.exec(enter(b, "SW1", "enable", "show storm-control")).slice(1).map(Number); };
  const [, dropped] = burst();
  assert.ok(dropped > 0);
  const limit = /`(storm-control broadcast rate \S+ burst \d+)`/.exec(guide("storm-control"))[1];
  enter(b, "SW1", "enable", "configure terminal", "interface p1", limit, "end");
  const [passed, none] = burst(30);   // however long the student leaves it running
  assert.ok(passed > 0 && none === 0, `${passed} ${none}`);
  assert.match(guide("storm-control"), /traffic 255\.255\.255\.255 rate 80kbit size 100/);
});

test("access lists: the implicit deny answers the sender", () => {
  const b = engineBackend(lab("acl-lab"));
  assert.match(createSession(b, "A").exec("ping 10.1.0.1").output, /administratively prohibited/);
  assert.doesNotMatch(guide("acl-lab"), /silently dropped/);
  assert.match(guide("acl-lab"), /no rule[^\n]*`administratively prohibited`/);
});

test("device security: the guide says how to answer the reload question", () => {
  const b = engineBackend(lab("device-security")), s = createSession(b, "SW1");
  for (const l of ["enable", "configure terminal", "line vty 0 4", "transport input all", "end"]) s.exec(l);
  s.exec("reload");
  assert.match(s.prompt(), /Save\? \[yes\/no\]/);
  assert.match(guide("device-security"), /`Save\? \[yes\/no\]`[^\n]*`no`/);
});
