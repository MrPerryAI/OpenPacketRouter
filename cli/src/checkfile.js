// `opr-cli FILE --check`: run the practice checks of a network file or a Studio project.
import fs from "node:fs";
import {yaml, spec as specMod} from "./engine-modules.js";
import {runPracticeChecks, mergeRows} from "./checks.js";

const MAP_UNITS_PER_METRE = 4;   // Studio's map scale (studio/src/wireless.js)
const LABEL = {done: "Done", no: "Not yet", wait: "Settling", broken: "Cannot run"};

/** Prints the results and returns the exit status: 0 every check is done, 1 some are not, 2 the file cannot be used. */
export function checkFile(file, {json = false, hints = false} = {}) {
  const fail = message => { console.error(`opr-cli: ${message}`); return 2; };
  let data;
  try { data = yaml.parseData(fs.readFileSync(file, "utf8"), file.replace(/\.opr$/i, ".json")); } catch (e) { return fail(`Could not read "${file}". ${e.message}`); }
  const project = data?.format === "opr-project";
  const spec = project ? data.spec : data;
  if (!specMod.validateSpec(spec).ok) return fail(`"${file}" is not a network this version can open: ${specMod.validateSpec(spec).errors[0].message}`);
  for (const w of specMod.validateSpec(spec).warnings) if (w.plain) console.error(`Warning: ${w.message}`);
  if (spec.checks === undefined || (Array.isArray(spec.checks) && !spec.checks.length)) return fail(`"${file}" has no checks.`);
  // A project keeps where the devices stand on the map, which decides what a wireless radio can hear.
  const layout = project && data.layout ? Object.fromEntries(Object.entries(data.layout).map(([name, p]) => [name, {x: p?.x / MAP_UNITS_PER_METRE, y: p?.y / MAP_UNITS_PER_METRE}])) : null;
  const results = mergeRows(Array.isArray(spec.checks) ? spec.checks : [], runPracticeChecks(spec, {layout}));
  if (json) console.log(JSON.stringify(results.map(({hint, ...r}) => hints ? {...r, hint} : r), null, 2));
  else for (const r of results) {
    console.log(`${LABEL[r.status].padEnd(12)}${r.text}`);
    if (r.seen) console.log(`${" ".repeat(12)}${r.seen}`);
    if (hints && r.status !== "done" && r.hint) console.log(`${" ".repeat(12)}Hint: ${r.hint}`);
  }
  return results.every(r => r.status === "done") ? 0 : 1;
}
