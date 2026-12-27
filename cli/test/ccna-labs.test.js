// The CCNA lab set (tools/ccna-labs/*.mjs): each lab starts unconfigured, its answer is accepted by every device's console,
// and every check in its guide passes on the finished network. The generated files must match the definitions.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {ROOT, COURSES, loadDefs, loadTasks, startSpec, freshBackend, applyConfig, applyAnswer, runChecks} from "../../tools/ccna-labs/lib.mjs";
import {validateSpec} from "../../engine/src/spec.js";
import {factoryNode} from "../../engine/src/management.js";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {runPracticeChecks} from "../src/checks.js";

const defs = await loadDefs();
const taskList = loadTasks();
const ALLOWED_START_KEYS = new Set(["name", "kind", "model", "powerAdapter"]);   // powerAdapter: false is how the device is built (no supply of its own), not configuration

test("the lab set covers all three courses", () => {
  for (const c of Object.keys(COURSES)) assert.ok(defs.some(d => d.course === c), `no ${c} lab`);
  assert.equal(new Set(defs.map(d => d.id)).size, defs.length);
});

test("the task list is well formed and every lab names real tasks", () => {
  assert.equal(taskList.tasks.length, 92);
  assert.equal(taskList.bySlug.size, 92, "slugs are unique");
  for (const t of taskList.tasks) assert.ok(/^[a-z0-9]+(-[a-z0-9]+)*$/.test(t.slug) && ["sim", "partial", "outside"].includes(t.scope) && t.task && t.number && t.section, t.slug);
  for (const d of defs) {
    assert.ok(d.covers?.length >= 1 && d.covers.length <= 4, `${d.id}: name one to four tasks in covers`);
    for (const slug of d.covers) assert.ok(taskList.bySlug.get(slug)?.scope !== undefined && taskList.bySlug.get(slug).scope !== "outside", `${d.id}: ${slug} is not a task the simulator teaches`);
  }
});

test("every sim task has a lab", () => {
  const without = taskList.tasks.filter(t => t.scope === "sim" && !defs.some(d => d.covers.includes(t.slug))).map(t => t.slug);
  assert.deepEqual(without, [], "sim tasks with no lab");
});

for (const def of defs) {
  test(`${def.id}: definition is complete and the start network is unconfigured`, () => {
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, "docs/labs", def.id + ".md"), "utf8"), /answer\.cfg/i);
    for (const k of ["title", "about", "goal", "scenario", "topic", "minutes"]) assert.ok(def[k], `${k} is set`);
    assert.ok(COURSES[def.course], "course");
    assert.ok(def.tasks.length >= 3 && def.tasks.every(t => t.title && t.text), "tasks");
    assert.ok(def.checks.length >= 2 && def.checks.every(c => c.device && c.command && c.expect && c.says), "checks");
    const spec = startSpec(def), names = new Set(spec.nodes.map(n => n.name));
    assert.ok(validateSpec(spec).ok, JSON.stringify(validateSpec(spec).errors));
    if (!def.start) for (const n of spec.nodes) {
      // A named device is exactly as it leaves the factory, apart from its name.
      if (def.named?.includes(n.name)) {
        const {hostname, ...factory} = factoryNode(def.nodes.find(x => x.name === n.name), def.links);
        assert.deepEqual(n, factory);
        assert.ok(createSession(engineBackend(spec), n.name, {mode: "priv"}).exec("show running-config").output.startsWith(`hostname ${n.name}\n`), `${n.name} opens under its own name`);
      }
      else for (const k of Object.keys(n)) assert.ok(ALLOWED_START_KEYS.has(k), `${n.name} starts with ${k}: nothing may be configured`);
    }
    for (const l of spec.links) for (const e of l.slice(0, 2)) assert.ok(names.has(e.split(":")[0]), `cable end ${e}`);
    for (const d of Object.keys(def.answer)) assert.ok(names.has(d), `answer device ${d}`);
    if (def.start) {   // a broken-start lab lists its faults, and every start device exists
      assert.ok(def.faults?.length >= 2 && def.faults.every(f => typeof f === "string" && f), "a broken-start lab lists at least two faults");
      for (const d of Object.keys(def.start)) assert.ok(names.has(d), `start device ${d}`);
    } else assert.ok(!def.faults, "faults belong to a broken-start lab");
    for (const c of def.checks) assert.ok(names.has(c.device), `check device ${c.device}`);
  });

  test(`${def.id}: the answer is accepted and every check passes`, () => {
    const backend = freshBackend(def), {refused, sessions} = applyAnswer(def, backend);
    assert.deepEqual(refused, []);
    for (const r of runChecks(def, backend, sessions)) assert.ok(r.ok, `${r.check.device}> ${r.check.command}\nexpected: ${r.check.says}\n${r.output}`);
  });

  test(`${def.id}: at least one check fails before the answer`, () => {
    const results = runChecks(def, freshBackend(def));
    assert.ok(results.some(r => !r.ok), "every check already passes on the unconfigured network");
    if (def.start) assert.ok(results.filter(r => !r.ok).length >= def.faults.length, `${def.faults.length} faults need at least that many failing checks, found ${results.filter(r => !r.ok).length}`);
    assert.ok(results.filter(r => /^ping /.test(r.check.command) && /answered/.test(String(r.check.expect)) && !/\b0 answered/.test(String(r.check.expect))).every(r => !r.ok), "a ping that should work already works before the answer");
  });
}

test("the labs that have practice checks write them into their network files", () => {
  assert.ok(defs.find(d => d.id === "srwe-02-vlans").practice?.length, "srwe-02 has practice checks");
  for (const d of defs.filter(d => d.practice)) {
    const spec = JSON.parse(fs.readFileSync(path.join(ROOT, "examples", d.id, "spec.json"), "utf8"));
    const project = JSON.parse(fs.readFileSync(path.join(ROOT, "examples", d.id, d.id + ".opr"), "utf8"));
    const written = d.faultFinding ? d.practice.map(c => ({...c, quiet: true})) : d.practice;
    assert.deepEqual(spec.checks, written, d.id);
    assert.deepEqual(project.spec.checks, written, d.id);
  }
});

const metres = layout => layout && Object.fromEntries(Object.entries(layout).map(([n, p]) => [n, {x: p.x / 4, y: p.y / 4}]));   // lab layouts are in map units
const show = results => results.map(r => `${r.status}  ${r.text}  ${r.seen}`).join("\n");
for (const def of defs.filter(d => d.practice)) {
  test(`${def.id}: practice checks can all run, and not all pass at the start`, () => {
    const results = runPracticeChecks(startSpec(def), {layout: metres(def.layout)});
    assert.equal(results.length, def.practice.length);
    assert.ok(results.every(r => r.status !== "broken" && r.status !== "wait"), show(results));
    assert.ok(results.some(r => r.status === "no"), show(results));
    for (const r of results) assert.ok(r.hint, `${r.text}: give a hint`);
  });
  test(`${def.id}: every practice check passes after the answer`, () => {
    const backend = freshBackend(def), {refused} = applyAnswer(def, backend);
    assert.deepEqual(refused, []);
    if (def.finish) assert.deepEqual(applyConfig(def.finish, backend).refused, []);   // steps of the guide the answer file stops short of
    const results = runPracticeChecks(backend.exportSpec(), {layout: metres(def.layout)});
    assert.ok(results.every(r => r.status === "done"), show(results));
  });
}

test("generated files are up to date", () => {
  execFileSync("node", [path.join(ROOT, "tools/gen-ccna-labs.mjs"), "--check"], {stdio: "pipe"});
});

test("every lab in the Lab list, hand-made ones included, is tagged and listed under its tasks", () => {
  const index = JSON.parse(fs.readFileSync(path.join(ROOT, "examples/index.json"), "utf8"));
  const coverage = fs.readFileSync(path.join(ROOT, "docs/labs/task-coverage.md"), "utf8").split("\n");
  for (const lab of index.labs) {
    assert.ok(lab.tasks?.length >= 1 && lab.tasks.length <= 4, `${lab.id}: name one to four tasks`);
    for (const slug of lab.tasks) {
      const task = taskList.bySlug.get(slug);
      assert.ok(task && task.scope !== "outside", `${lab.id}: ${slug} is not a task the simulator teaches`);
      assert.ok(coverage.find(l => l.startsWith(`| ${task.task} |`))?.includes(`[${lab.id}](`), `${lab.id} is missing from the ${slug} row`);
    }
  }
  for (const line of coverage) for (const [, target] of line.matchAll(/\]\(([^)]+\.md)\)/g)) assert.ok(fs.existsSync(path.join(ROOT, "docs/labs", target)), target);
});

test("the lab counts in docs/STATUS.md are the generator's", () => {
  const labs = JSON.parse(fs.readFileSync(path.join(ROOT, "examples/index.json"), "utf8")).labs;
  const course = defs.filter(d => d.course !== "NET").length, net = defs.length - course;
  const status = fs.readFileSync(path.join(ROOT, "docs/STATUS.md"), "utf8");
  assert.ok(status.includes(`${defs.length} generated labs (${course} in CCNA course order, ${net} for the PA 11.0901 task list) and ${labs.length - defs.length} hand-made ones, ${labs.length} in all`), "run node tools/gen-ccna-labs.mjs");
});
