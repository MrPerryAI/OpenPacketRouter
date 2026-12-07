#!/usr/bin/env node
// Builds the CCNA lab set from tools/ccna-labs/*.mjs. For each lab it writes
//   examples/<id>/spec.json, actions.json, <id>.opr   the starting network (cabled, unconfigured)
//   examples/<id>/answer.cfg                          the finished configuration, one section per device
//   examples/<id>/README.md                           a pointer to the guide
//   docs/labs/<id>.md                                 the student guide (tasks, check your work)
// and updates the generated blocks in examples/index.json and docs/labs/README.md. `--check` exits 1 when a file is out of date.
// Sample output in the guides is what the engine prints after the answer is applied, so it cannot drift from the product.
import fs from "node:fs";
import path from "node:path";
import {ROOT, COURSES, loadDefs, startSpec, answerFile, freshBackend, applyAnswer, runChecks} from "./ccna-labs/lib.mjs";
import {autoLayout} from "../studio/src/layout.js";

const check = process.argv.includes("--check");
let stale = 0;
const write = (file, text) => {
  const f = path.join(ROOT, file);
  if (check) { if (!fs.existsSync(f) || fs.readFileSync(f, "utf8") !== text) { console.error(`${file} is out of date`); stale++; } return; }
  fs.mkdirSync(path.dirname(f), {recursive: true}); fs.writeFileSync(f, text);
};
const json = o => JSON.stringify(o, null, 1) + "\n";
const MAX_SAMPLE = 14;
// A start network has nothing to run yet, so the script is a one-second wait: the Actions list stays empty of noise, and the file is a valid non-empty script.
const ACTIONS = [{do: "wait", seconds: 1}];

function guide(def, results) {
  const L = [];
  const spec = startSpec(def);
  L.push(`# ${def.title}`, "", `**Course:** ${def.course}, ${COURSES[def.course]}. **Topic:** ${def.topic}. **Time:** about ${def.minutes} minutes.`, "",
    def.goal, "", "## The network", "", def.scenario, "");
  L.push("| Device | Model | Role |", "|---|---|---|");
  for (const n of spec.nodes) L.push(`| ${n.name} | ${n.model || n.kind} | ${def.roles?.[n.name] || n.kind} |`);
  L.push("", "Cables:", "");
  for (const [a, b, , o] of spec.links) L.push(`- ${a} to ${b}${o?.cable ? ` (${o.cable} cable)` : ""}`);
  if (def.plan) {
    L.push("", "Addressing plan:", "", `| ${def.plan.columns.join(" | ")} |`, `|${def.plan.columns.map(() => "---").join("|")}|`);
    for (const r of def.plan.rows) L.push(`| ${r.join(" | ")} |`);
  }
  L.push("", "## Start", "",
    `In Studio, choose **${def.title}** in the Lab list, or open \`examples/${def.id}/${def.id}.opr\` with Open project. Every device is cabled and has no configuration.`, "",
    "## Run it from a terminal", "", "```bash", `node cli/bin/opr-cli.mjs examples/${def.id}/spec.json DEVICE`, "```", "", "## Tasks", "");
  def.tasks.forEach((t, i) => { L.push(`${i + 1}. **${t.title}.** ${t.text}`); if (t.hint) L.push(`   Hint: ${t.hint}`); });
  L.push("", "## Check your work", "", "On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.", "");
  const seen = new Set();
  for (const r of results) {
    const c = r.check;
    const first = !seen.has(c.device); seen.add(c.device);
    if (c.reply) L.push("```console", `Password: ${c.command}`, "```", "");   // the answer to a password prompt, not a command
    else L.push("```console", ...(first ? [`${c.device}> enable`] : []), `${c.device}> ${c.command}`, "```", "");
    L.push(`You should see: ${c.says}`, "");
    if (c.sample !== false && !/^ping /.test(c.command) && !/running-config/.test(c.command)) {
      const lines = r.output.split("\n");
      L.push("```text", ...lines.slice(0, MAX_SAMPLE), ...(lines.length > MAX_SAMPLE ? ["..."] : []), "```", "");
    }
  }
  if (def.troubleshooting?.length) { L.push("## If a check fails", ""); for (const t of def.troubleshooting) L.push(`- ${t}`); L.push(""); }
  L.push("## The finished configuration", "", `The answer for every device is in [answer.cfg](../../examples/${def.id}/answer.cfg). Compare it with what you typed using \`show running-config\`.`, "");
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
  write(`${dir}/actions.json`, json(ACTIONS));
  write(`${dir}/${def.id}.opr`, JSON.stringify({format: "opr-project", version: 1, spec, actions: [], layout: def.layout ?? autoLayout(spec)}, null, 2) + "\n");
  write(`${dir}/answer.cfg`, answerFile(def));
  write(`${dir}/README.md`, `# ${def.title}\n\nA ${def.course} lab: ${def.about}\n\nStudent guide: [docs/labs/${def.id}.md](../../docs/labs/${def.id}.md). The start file is \`${def.id}.opr\`, the finished configuration \`answer.cfg\`. Both are generated from \`tools/ccna-labs/${def.id}.mjs\` by \`node tools/gen-ccna-labs.mjs\`.\n`);
  write(`docs/labs/${def.id}.md`, guide(def, results));
  entries.push({id: def.id, name: def.title, about: def.about, group: `${def.course}: ${def.topic}`, spec: `${def.id}/spec.json`, actions: `${def.id}/actions.json`, readme: `${def.id}/README.md`, project: `${def.id}/${def.id}.opr`});
}

// examples/index.json: the generated labs come first, in course order; the older feature demos follow.
const indexFile = path.join(ROOT, "examples/index.json");
const index = JSON.parse(fs.readFileSync(indexFile, "utf8"));
const ours = new Set(entries.map(e => e.id));
index.labs = [...entries, ...index.labs.filter(l => !l.group && !ours.has(l.id))];
write("examples/index.json", json(index));

// docs/labs/README.md: a generated block between two markers.
const readmeFile = path.join(ROOT, "docs/labs/README.md");
let text = fs.readFileSync(readmeFile, "utf8");
const block = ["<!-- ccna-labs:start (generated by tools/gen-ccna-labs.mjs) -->", ""];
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

if (stale) { console.error("run node tools/gen-ccna-labs.mjs"); process.exit(1); }
