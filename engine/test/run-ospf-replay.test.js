// tools/run_ospf.mjs, replaying an ospfd run (validate/ospf): cable changes and snapshots happen at the seconds that run gives.
import {test} from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const router = (name, id, ip) => ({name, kind: "router", ifaces: {eth0: ip}, ospf: {routerId: id, networks: ["10.0.0.0/8"], interfaces: {eth0: {hello: 1, dead: 4, type: "point-to-point"}}}});

function run(steps, replay) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opr-replay-"));
  try {
    const file = (name, data) => { const p = path.join(dir, name); fs.writeFileSync(p, JSON.stringify(data)); return p; };
    const spec = {version: 1, nodes: [router("R1", "1.1.1.1", "10.12.0.1/24"), router("R2", "2.2.2.2", "10.12.0.2/24")], links: [["R1:eth0", "R2:eth0", 1]]};
    const args = [path.join(here, "..", "tools", "run_ospf.mjs"), file("net.json", spec), file("steps.json", steps), ...(replay ? [file("phase.json", {_replay: replay})] : [])];
    return JSON.parse(execFileSync(process.execPath, args, {encoding: "utf8"}));
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
}

// ospfd's waits run on a schedule of their own, so reading one snapshot slowly leaves less than the step's wait between a
// cable change and the next snapshot. The engine has to look when ospfd looked, not a full wait after the change.
const steps = [{wait: 10}, {snapshot: "converged"}, {linkDown: "R1:eth0"}, {wait: 10}, {snapshot: "cut"}, {linkUp: "R1:eth0"}, {wait: 10}, {snapshot: "restored"}];

test("replay: each snapshot is taken at the second the ospfd run took it, also when that is less than the step's wait after a cable change", () => {
  const out = run(steps, {links: [14, 27], snapshots: [10, 21, 33]});
  assert.deepEqual(out.steps.filter(s => s.snapshot).map(s => s.t), [10, 21, 33]);
  assert.deepEqual(out.linkTimes, [14, 27]);
});

test("without a replay the steps' own waits decide the times", () => {
  assert.deepEqual(run(steps).steps.filter(s => s.snapshot).map(s => s.t), [10, 20, 30]);
});

// ospfd's routers are asked one after another, which takes seconds on a busy machine: what the last one says is that much
// later than the snapshot's time (where the packets of that snapshot end). The engine reads each router when ospfd was asked.
test("replay: each router is read at the second ospfd was asked, and the snapshot's packets still end at its own time", () => {
  const back = [{wait: 10}, {linkDown: "R1:eth0"}, {wait: 2}, {linkUp: "R1:eth0"}, {wait: 1}, {snapshot: "back"}];
  const read = reads => run(back, {links: [10, 12], snapshots: [12.5], reads}).steps.find(s => s.snapshot);
  const states = s => ["R1", "R2"].map(r => s.routers[r].neighbors.map(n => n.state).join());
  const early = read([{R1: 12.5, R2: 12.5}]), late = read([{R1: 12.5, R2: 18}]);   // the adjacency is Full again between those seconds
  assert.notEqual(states(early)[1], "Full");
  assert.deepEqual(states(late), [states(early)[0], "Full"]);
  assert.deepEqual([late.t, late.packets], [early.t, early.packets]);
});

// ospfd's routers are configured one after another, all shortly before the run's clock starts. Their timers (Hello, retransmission)
// count from then, so the engine starts each router's OSPF at that second and still reports times on the run's own clock.
test("replay: each router's OSPF starts when ospfd's did, and every time is still given on the run's clock", () => {
  const out = run(steps, {starts: {"1.1.1.1": -0.8, "2.2.2.2": -0.3}, links: [14, 27], snapshots: [10, 21, 33], reads: [{R1: 10.5, R2: 11}, {}, {}]});
  const near = (got, want) => assert.ok(Math.abs(got - want) < 0.01, `${got} is not ${want}`);
  const firstHello = r => out.packets.find(p => p.type === "hello" && p.cable.startsWith(`${r}:`)).t;
  near(firstHello("R1"), -0.8);
  near(firstHello("R2"), -0.3);
  out.steps.filter(s => s.snapshot).forEach((s, i) => near(s.t, [10, 21, 33][i]));
  [14, 27].forEach((t, i) => near(out.linkTimes[i], t));
});

test("a recorded Hello timer only affects the next window and resets on link loss", () => {
  const replay = {links: [14, 27], snapshots: [10.5, 21, 33]};
  const base = run(steps, replay);
  const out = run(steps, {...replay, helloStarts: [{"R1:eth0": 10.125}]});
  const times = result => result.packets.filter(p => p.type === "hello" && p.cable.startsWith("R1:")).map(p => p.t);
  assert.deepEqual(times(out).filter(t => t <= 10.5 || t >= 27), times(base).filter(t => t <= 10.5 || t >= 27));
  assert.deepEqual(times(out).filter(t => t > 10.5 && t < 27), [11.125, 12.125, 13.125]);
});
