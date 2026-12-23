// The practice check that looks at a cable itself, and lab net-18 against the ways round it.
import test from "node:test";
import assert from "node:assert/strict";
import {runPracticeChecks, checkProblem} from "../src/checks.js";
import {loadDefs, startSpec} from "../../tools/ccna-labs/lib.mjs";

const up = "GigabitEthernet0/1";
const base = link => ({version: 1, nodes: [{name: "A", kind: "switch", model: "S24"}, {name: "B", kind: "switch", model: "S24"}], links: link ? [link] : []});
const cable = opts => [`A:${up}`, `B:${up}`, 1, {cable: "fiber", ...opts}];
const run = (link, extra) => runPracticeChecks({...base(link), checks: [{type: "cable", text: "The run", device: "A", peer: "B", length: 160, named: true, ...extra}]})[0];
const not = (link, pattern, extra) => { const r = run(link, extra); assert.equal(r.status, "no", r.seen); assert.match(r.seen, pattern); };

test("a cable check reads a missing length or type as not done yet", () => {
  assert.equal(run(cable({fiber: "om3", length: 160})).status, "done");
  not(cable({fiber: "om3"}), /no length/);
  not(cable({length: 160}), /no fiber type/);
  not(cable({}), /no length/);
  not(null, /no cable between A and B/);
  not(cable({fiber: "om3", length: 20}), /20 m.*160 m/);
  not(cable({fiber: "om3", length: 900}), /is down.*550 m/);
  not(cable({fiber: "om3", length: 160}), /both ends/, {modules: true});
  not(cable({fiber: "om3", length: 160}), /OM3, not OS2/i, {fiber: "os2"});
  assert.equal(run(cable({fiber: "om3", length: 160}), {connector: "LC", media: "fiber"}).status, "done");
  not(cable({fiber: "om3", length: 160}), /twinax/, {media: "twinax", named: false});
  assert.equal(checkProblem({type: "cable", text: "x", device: "A", peer: "Z"}, base(null)), "There is no device called Z in this network.");
});

const lab = (await loadDefs()).find(d => d.id === "net-18-cables-and-connectors");
const solved = () => ({...startSpec(lab), links: structuredClone(lab.fixedLinks)});
const between = (s, a, b) => s.links.find(l => l[0].startsWith(a + ":") && l[1].startsWith(b + ":"));
const unfinished = s => runPracticeChecks(s).filter(r => r.status !== "done").map(r => r.text);

test("net-18: the finished cabling passes", () => assert.deepEqual(unfinished(solved()), []));

test("net-18: clearing a length or leaving a cable bare does not pass", () => {
  for (const [a, b] of [["CORE", "ANNEX"], ["CORE", "BRANCH"], ["CORE", "OFFICE"], ["CORE", "RACK"]]) {
    const cleared = solved(); delete between(cleared, a, b)[3].length;
    assert.ok(unfinished(cleared).length, `${b} with no length`);
  }
  for (const b of ["ANNEX", "BRANCH"]) {
    const bare = solved(); between(bare, "CORE", b)[3] = {cable: "fiber"};
    assert.ok(unfinished(bare).length, `${b} bare`);
    const start = startSpec(lab); delete between(start, "CORE", b)[3].length;
    assert.ok(unfinished(start).length, `${b}: the starting cable with its length cleared`);
  }
});

test("net-18: LX over 160 m of multimode is a right answer for the annex", () => {
  const s = solved(); between(s, "CORE", "ANNEX")[3].transceivers = ["lx", "lx"];
  assert.deepEqual(unfinished(s), []);
});

test("cable checks require compatible media and explain categories", () => {
  not(cable({length: 160, fiber: "om3"}), /fiber, not twisted pair/, {category: "cat6"});
  const copper = ["A:FastEthernet0/1", "B:FastEthernet0/1", 1, {category: "cat6a", length: 3}];
  not(copper, /fiber/, {length: 2, modules: true, named: false});
  not(copper, /Cat 6a, not Cat 6/, {length: 2, category: "cat6"});
});
test("fractional cable lengths", () => {
  assert.equal(checkProblem({type: "cable", text: "x", device: "A", peer: "B", length: 2.5}, base(null)), "");
});

test("cable requirements must describe one possible medium", () => {
  const problem = fields => checkProblem({type: "cable", text: "run", device: "A", peer: "B", ...fields}, base(null));
  for (const fields of [{media: "twinax", named: true}, {media: "coax", named: true}, {media: "twinax", modules: true}, {media: "twisted pair", modules: true},
    {media: "fiber", category: "cat6"}, {category: "cat6", fiber: "om3"}, {connector: "RJ-45", fiber: "os2"}, {media: "coax", connector: "LC"}])
    assert.match(problem(fields), /cable|fiber|twisted pair/i);
  assert.equal(problem({connector: "LC", named: true, modules: true}), "");
});
