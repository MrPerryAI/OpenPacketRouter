#!/usr/bin/env node
// Builds the CCNA lab set from tools/ccna-labs/*.mjs. For each lab it writes
//   examples/<id>/spec.json, actions.json, <id>.opr   the starting network (cabled, unconfigured)
//   examples/<id>/answer.cfg                          the finished configuration, one section per device
//   examples/<id>/README.md                           a pointer to the guide
//   docs/labs/<id>.md                                 the student guide (tasks, check your work)
//   docs/labs/task-coverage.md                        which labs teach each task of the PA 11.0901 task list (docs/tasks/pa-11.0901.json)
// A lab with `start` begins as a broken network (the faults are typed through the devices' consoles); its answer is the fixes.
// and updates the generated blocks in examples/index.json and docs/labs/README.md. `--check` exits 1 when a file is out of date.
// Sample output in the guides is what the engine prints after the answer is applied, so it cannot drift from the product.
import fs from "node:fs";
import path from "node:path";
import {ROOT, COURSES, loadDefs, loadTasks, startSpec, answerFile, freshBackend, applyAnswer, runChecks} from "./ccna-labs/lib.mjs";
import {autoLayout} from "../studio/src/layout.js";
import {linkFacts} from "../studio/src/cables.js";
import {hasDetail} from "../engine/src/cable.js";

const check = process.argv.includes("--check");
let stale = 0;
const write = (file, text) => {
  const f = path.join(ROOT, file);
  if (check) { if (!fs.existsSync(f) || fs.readFileSync(f, "utf8") !== text) { console.error(`${file} is out of date`); stale++; } return; }
  fs.mkdirSync(path.dirname(f), {recursive: true}); fs.writeFileSync(f, text);
};
const json = o => JSON.stringify(o, null, 1) + "\n";
const MAX_SAMPLE = 14;
const taskList = loadTasks();
// A start network has nothing to run yet, so the script is a one-second wait: the Actions list stays empty of noise, and the file is a valid non-empty script.
const ACTIONS = [{do: "wait", seconds: 1}];

function guide(def, results) {
  const L = [];
  const spec = startSpec(def);
  L.push(`# ${def.title}`, "", `**Course:** ${def.course}, ${COURSES[def.course]}. **Topic:** ${def.topic}. **Time:** about ${def.minutes} minutes.`, "",
    def.goal, "", "Task list:", "", ...def.covers.map(slug => `- ${taskList.bySlug.get(slug).task}`), "", "## The network", "", def.scenario, "");
  L.push("| Device | Model | Role |", "|---|---|---|");
  for (const n of spec.nodes) L.push(`| ${n.name} | ${n.model || n.kind} | ${def.roles?.[n.name] || n.kind} |`);
  L.push("", "Cables:", "");
  for (const l of spec.links) {
    const [a, b, , o] = l, f = o && hasDetail(o) ? linkFacts(spec, l) : null;
    L.push(`- ${a} to ${b}${f ? ` (${f.type}, ${f.connector}, ${f.length} m)` : o?.cable ? ` (${o.cable === "catv" ? "coaxial TV" : o.cable} cable)` : ""}`);
  }
  if (def.plan) {
    L.push("", "Addressing plan:", "", `| ${def.plan.columns.join(" | ")} |`, `|${def.plan.columns.map(() => "---").join("|")}|`);
    for (const r of def.plan.rows) L.push(`| ${r.join(" | ")} |`);
  }
  L.push("", "## Start", "",
    `In Studio, choose **${def.title}** in the Lab list. ${def.startNote ?? (def.start ? "Every device is cabled and configured, but the network has faults you must find." : def.named ? `Every device is cabled. Nothing is configured except the ${def.named.length > 1 ? "names" : "name"} of ${def.named.join(" and ")}.` : "Every device is cabled and has no configuration.")}`, "",
    "## Run it from a terminal", "", "```bash", `node cli/bin/opr-cli.mjs examples/${def.id}/spec.json DEVICE`, "```", "", "## Tasks", "");
  def.tasks.forEach((t, i) => { L.push(`${i + 1}. **${t.title}.** ${t.text}`); if (t.hint) L.push(`   Hint: ${t.hint}`); });
  L.push("", "## Check your work", "", ...(def.practice ? ["In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.", ""] : []), `On a device console (double-click the device, then CLI), run these commands on the devices named. ${def.faultFinding ? "The line under each command says what to look for when the work is finished." : "Each result below is what the device prints with the finished configuration."}`, "");
  const seen = new Set();
  for (const r of results) {
    const c = r.check;
    const first = !seen.has(c.device); seen.add(c.device);
    if (c.unplug) { const [device, port] = c.unplug.split(":"); L.push(`Unplug the cable from ${device} ${port}. In Studio, double-click ${device}, open **Physical**, select the port and choose **Unplug cable**.`, ""); }
    if (c.plug) { const [device, port] = c.plug.split(":"); L.push(`Plug the cable back into ${device} ${port}. In Studio, double-click ${device}, open **Physical**, select the port and choose **Replug cable**.`, ""); }
    if (c.sayWait) L.push(`Wait ${c.wait} seconds (\`wait ${c.wait}\` in a terminal).`, "");
    if (c.atOnce) L.push(`In Simulation, send these pings before you step forward, so they start at the same time: ${c.atOnce.map(([from, to]) => `${from} to ${to}`).join(", ")}.`, "");
    if (c.silent) { L.push(`On ${c.device}, run \`${c.command}\`. It prints nothing. ${c.says}`, ""); continue; }   // `silent`: a console line that prints nothing is told in words
    if (c.reply) L.push("```console", `Password: ${c.command}`, "```", "");   // the answer to a password prompt, not a command
    else {
      // The prompt is the one the console really shows: the factory's name on a device nobody has named, the far
      // device's inside a remote session. Then the guide says whose console it is.
      const [, name, sign] = /^(.*)([>#])$/.exec(r.prompt.trim());
      if (name !== c.device) L.push(`At the ${c.device} console:`, "");
      L.push("```console", ...(first ? [`${name}> enable`] : []), `${name}${sign} ${c.command}`, "```", "");
    }
    L.push(`You should see: ${c.says}`, "");
    if (!def.faultFinding && c.sample !== false && !/^ping /.test(c.command) && !/running-config/.test(c.command)) {
      const lines = r.output.split("\n");
      L.push("```text", ...lines.slice(0, MAX_SAMPLE), ...(lines.length > MAX_SAMPLE ? ["..."] : []), "```", "");
    }
  }
  if (def.troubleshooting?.length) { L.push("## If a check fails", ""); for (const t of def.troubleshooting) L.push(`- ${t}`); L.push(""); }
  if (def.further?.length) { L.push("## Go further", ""); for (const t of def.further) L.push(`- ${t}`); L.push(""); }
  return L.join("\n");
}

const defs = await loadDefs();
const entries = [], readme = [];
for (const def of defs) {
  const spec = startSpec(def);
  const backend = freshBackend(def), applied = applyAnswer(def, backend);
  if (applied.refused.length) throw new Error(`${def.id}: the answer was refused:\n${applied.refused.join("\n")}`);
  const results = runChecks(def, backend, applied.sessions);
  const failed = results.filter(r => !r.ok);
  if (failed.length) throw new Error(`${def.id}: checks fail with the answer applied:\n${failed.map(r => `${r.check.device}> ${r.check.command}\n${r.output}`).join("\n")}`);
  const dir = `examples/${def.id}`;
  write(`${dir}/spec.json`, json(spec));
  write(`${dir}/actions.json`, json(def.actions ?? ACTIONS));
  write(`${dir}/${def.id}.opr`, JSON.stringify({format: "opr-project", version: 1, spec, actions: def.actions ?? [], layout: def.layout ?? autoLayout(spec)}, null, 2) + "\n");
  write(`${dir}/answer.cfg`, answerFile(def));
  write(`${dir}/README.md`, `# ${def.title}\n\nA ${def.course} lab: ${def.about}\n\nStudent guide: [docs/labs/${def.id}.md](../../docs/labs/${def.id}.md). The start file is \`${def.id}.opr\`, the finished configuration \`answer.cfg\`. Both are generated from \`tools/ccna-labs/${def.id}.mjs\` by \`node tools/gen-ccna-labs.mjs\`.\n`);
  write(`docs/labs/${def.id}.md`, guide(def, results));
  entries.push({id: def.id, name: def.title, about: def.about, group: `${def.course}: ${def.topic}`, tasks: def.covers, spec: `${def.id}/spec.json`, actions: `${def.id}/actions.json`, readme: `${def.id}/README.md`, project: `${def.id}/${def.id}.opr`});
}

// examples/index.json: the generated labs come first, in course order; the older feature demos follow.
const indexFile = path.join(ROOT, "examples/index.json");
const index = JSON.parse(fs.readFileSync(indexFile, "utf8"));
const ours = new Set(entries.map(e => e.id));
index.labs = [...entries, ...index.labs.filter(l => !l.group && !ours.has(l.id))];
const handMade = index.labs.filter(l => !ours.has(l.id));

// docs/labs/task-coverage.md: per task-list section, what the simulator can teach and which labs do.
{
  // The hand-made labs name their tasks in examples/index.json (`tasks`); one without a guide in docs/labs links to its folder.
  const tagged = [...defs.map(d => ({id: d.id, tasks: d.covers})), ...handMade];
  const labsFor = slug => tagged.filter(d => d.tasks?.includes(slug));
  const page = id => fs.existsSync(path.join(ROOT, "docs/labs", `${id}.md`)) ? `${id}.md` : `../../examples/${id}/README.md`;
  const L = ["# Labs by task list", "",
    `The labs follow the ${taskList.source}. Each lab names the tasks it teaches; the task wording is what matters, because task numbers change between revisions (the stable name of a task is its slug in [docs/tasks/pa-11.0901.json](../tasks/pa-11.0901.json)). Scope: **sim** means the simulator teaches the whole task, **partial** means it teaches part of it. Hardware, safety, operating systems, tools and soft-skill tasks are outside the simulator and are not listed.`,
    "", "This file is generated by `node tools/gen-ccna-labs.mjs`.", ""];
  const sections = [...new Set(taskList.tasks.map(t => t.section))];
  for (const sec of sections) {
    const mine = taskList.tasks.filter(t => t.section === sec && t.scope !== "outside");
    if (!mine.length) continue;
    L.push(`## ${sec}`, "", "| Task | No. | Scope | Labs |", "|---|---|---|---|");
    for (const t of mine) L.push(`| ${t.task} | ${t.number} | ${t.scope} | ${labsFor(t.slug).map(d => `[${d.id}](${page(d.id)})`).join(", ") || "none yet"} |`);
    L.push("");
  }
  const missing = taskList.tasks.filter(t => t.scope !== "outside" && !labsFor(t.slug).length);
  const sim = taskList.tasks.filter(t => t.scope === "sim"), partial = taskList.tasks.filter(t => t.scope === "partial");
  L.push("## Not covered yet", "");
  if (missing.length) L.push(...missing.map(t => `- ${t.task} (${t.number}, ${t.scope})`));
  else L.push("Every sim and partial task has at least one lab.");
  L.push("", "## Totals", "", `- sim tasks with a lab: ${sim.filter(t => labsFor(t.slug).length).length} of ${sim.length}`, `- partial tasks with a lab: ${partial.filter(t => labsFor(t.slug).length).length} of ${partial.length}`, `- outside the simulator: ${taskList.tasks.filter(t => t.scope === "outside").length} tasks`, "");
  write("docs/labs/task-coverage.md", L.join("\n"));
}

// Studio can group the Lab list by task-list section: each section with the slugs of the tasks the simulator teaches.
index.taskSections = [...new Set(taskList.tasks.map(t => t.section))]
  .map(name => ({name, tasks: taskList.tasks.filter(t => t.section === name && t.scope !== "outside").map(t => t.slug)})).filter(s => s.tasks.length);
write("examples/index.json", json(index));

// docs/labs/README.md: a generated block between two markers.
const readmeFile = path.join(ROOT, "docs/labs/README.md");
let text = fs.readFileSync(readmeFile, "utf8");
const block = ["<!-- ccna-labs:start (generated by tools/gen-ccna-labs.mjs) -->", "", "These labs are also listed by task in [task-coverage.md](task-coverage.md).", ""];
for (const course of Object.keys(COURSES)) {
  const mine = defs.filter(d => d.course === course);
  if (!mine.length) continue;
  block.push(`### ${course}: ${COURSES[course]}`, "", "| Lab | Topic |", "|---|---|", ...mine.map(d => `| [${d.title}](${d.id}.md) | ${d.topic} |`), "");
}
block.push("<!-- ccna-labs:end -->");
const re = /<!-- ccna-labs:start[\s\S]*?<!-- ccna-labs:end -->/;
if (!re.test(text)) throw new Error("docs/labs/README.md lost its ccna-labs markers");
text = text.replace(re, () => block.join("\n"));
write("docs/labs/README.md", text);

// docs/STATUS.md: the lab counts.
{
  const file = path.join(ROOT, "docs/STATUS.md"), net = defs.filter(d => d.course === "NET").length;
  const marks = /(<!-- lab-counts -->)[\s\S]*?(<!-- \/lab-counts -->)/, status = fs.readFileSync(file, "utf8");
  if (!marks.test(status)) throw new Error("docs/STATUS.md lost its lab-counts markers");
  write("docs/STATUS.md", status.replace(marks, `$1${defs.length} generated labs (${defs.length - net} in CCNA course order, ${net} for the PA 11.0901 task list) and ${handMade.length} hand-made ones, ${index.labs.length} in all$2`));
}

if (stale) { console.error("run node tools/gen-ccna-labs.mjs"); process.exit(1); }
