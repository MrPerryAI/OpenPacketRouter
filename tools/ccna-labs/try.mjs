#!/usr/bin/env node
// While writing a lab: node tools/ccna-labs/try.mjs ID [--out]
// Applies the answer to the unconfigured network and prints every refused line and every check (with the output of the failing ones; --out shows all).
import {loadDefs, freshBackend, applyAnswer, runChecks} from "./lib.mjs";
const [id, flag] = process.argv.slice(2);
const def = (await loadDefs()).find(d => d.id === id);
if (!def) { console.error(`no lab ${id}`); process.exit(2); }
const before = runChecks(def, freshBackend(def));
const backend = freshBackend(def), {refused, sessions} = applyAnswer(def, backend);
for (const r of refused) console.log("REFUSED", r);
let bad = refused.length;
for (const r of runChecks(def, backend, sessions)) {
  console.log(r.ok ? "ok  " : "FAIL", `${r.check.device}> ${r.check.command}`);
  if (!r.ok || flag === "--out") console.log(r.output.split("\n").map(l => "     " + l).join("\n"));
  if (!r.ok) bad++;
}
console.log(`on the unconfigured network ${before.filter(r => !r.ok).length} of ${before.length} checks fail (at least one must)`);
process.exit(bad ? 1 : 0);
