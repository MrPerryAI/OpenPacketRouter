// Dynamic NAT with pools (engine/src/nat.js). The translation of overload-pool flows is compared with nftables in validate/nat (network nat-pool-lab);
// pool exhaustion and the 24 h host mappings are a teaching model (Linux has no allocator).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {runActions, validateSpec, Network} from "../src/index.js";

const lab = () => JSON.parse(fs.readFileSync(new URL("../../validate/nat/nat-pool-lab.json", import.meta.url)));
const actions = () => JSON.parse(fs.readFileSync(new URL("../../validate/nat/nat-pool-lab.actions.json", import.meta.url)));
const setNat = (s, f) => { const r = s.nodes.find(n => n.name === "R"); f(r.nat); return s; };

test("the pool lab validates", () => { const v = validateSpec(lab(), actions()); assert.ok(v.ok, JSON.stringify(v.errors)); assert.deepEqual(v.warnings, []); });

test("overload pool: hosts share the first pool address and are told apart by port", () => {
  const res = runActions(lab(), [{do: "ping", src: "B", dst: "203.0.113.50"}, {do: "tcp", src: "W", dst: "203.0.113.50", port: 80, size: 10}]);
  assert.ok(res.every(r => r.result.ok), JSON.stringify(res.map(r => r.result)));
  const ct = res.flatMap(r => r.nat.R);
  assert.ok(ct.every(c => c.reply.dst === "203.0.113.100"), JSON.stringify(ct));
});

test("non-overload pool: each host gets its own address, in order; a third host finds the pool empty (host unreachable)", () => {
  const s = setNat(lab(), nat => { nat.dynamic = [{acl: "LAN", pool: "SMALL"}]; });
  const res = runActions(s, [{do: "ping", src: "B", dst: "203.0.113.50"}, {do: "ping", src: "W", dst: "203.0.113.50"}, {do: "ping", src: "A", dst: "203.0.113.50"}, {do: "ping", src: "B", dst: "203.0.113.50"}]);
  assert.deepEqual(res.map(r => r.result.ok), [true, true, false, true]);
  assert.equal(res[2].result.error, "host unreachable"); assert.equal(res[2].result.from, "10.1.0.1");
  const tr = [...new Set(res[3].nat.R.map(c => c.orig.src + ">" + c.reply.dst))].sort().map(x => x.split(">"));
  assert.deepEqual(tr, [["10.1.0.11", "203.0.113.101"], ["10.1.0.20", "203.0.113.102"]].sort());
});

test("a host mapping is released after 24 hours idle, and the freed address is handed to the next host", () => {
  const net = Network.fromSpec(setNat(lab(), nat => { nat.dynamic = [{acl: "LAN", pool: "SMALL"}]; }));
  const nat = net.node("R").nat;
  const pk = src => ({src, dst: "203.0.113.50", proto: "icmp", ttl: 64, icmp: {type: 8, id: 1, seq: 1}});
  const give = src => nat.post(null, "eth0", "eth1", pk(src));
  assert.ok(give("10.1.0.11") && give("10.1.0.20"));
  assert.equal(give("10.1.0.12"), null);
  assert.equal(nat.poolStats().find(p => p.name === "SMALL").misses, 1);
  net.run(net.time + 86400 + 1);
  assert.equal(nat.translations().length, 0, "everything expired");
  assert.equal(give("10.1.0.12").src, "203.0.113.101", "the first free address goes to the next host");
});

test("clear and statistics: pools show allocation and misses; clearing frees the addresses", () => {
  const net = Network.fromSpec(setNat(lab(), nat => { nat.dynamic = [{acl: "LAN", pool: "SMALL"}]; }));
  const nat = net.node("R").nat;
  nat.post(null, "eth0", "eth1", {src: "10.1.0.11", dst: "203.0.113.50", proto: "icmp", ttl: 64, icmp: {type: 8, id: 1, seq: 1}});
  assert.deepEqual(nat.poolStats().map(p => [p.name, p.total, p.allocated]), [["BIG", 3, 0], ["SMALL", 2, 1]]);
  nat.clear(); assert.equal(nat.poolStats().find(p => p.name === "SMALL").allocated, 0);
});

test("the spec check catches bad pools and dynamic rules", () => {
  const msgs = s => validateSpec(s).errors.map(e => e.message).join("\n");
  assert.match(msgs(setNat(lab(), n => { n.pools.X = {start: "203.0.113.20", end: "203.0.113.10", prefix: 24}; })), /start is above end/);
  assert.match(msgs(setNat(lab(), n => { n.pools.X = {start: "203.0.113.20", end: "203.0.114.30", prefix: 24}; })), /not in one/);
  assert.match(msgs(setNat(lab(), n => { n.pools.X = {start: "203.0.113.1", end: "203.0.113.3", prefix: 24}; })), /contains the address of eth1/);
  // a rule may be typed before its list or pool: the spec is accepted, with a warning, and the rule selects nothing
  const warned = s => { const v = validateSpec(s); assert.ok(v.ok, msgs(s)); return v.warnings.map(e => e.message).join("\n"); };
  assert.match(warned(setNat(lab(), n => { n.dynamic = [{acl: "NOPE", pool: "SMALL"}]; })), /configured access list/);
  assert.match(warned(setNat(lab(), n => { n.dynamic = [{acl: "LAN", pool: "NOPE"}]; })), /pool in nat.pools/);
});
