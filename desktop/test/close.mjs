// Closing, quitting and reloading with unsaved work. The real app runs with close/driver.mjs inside it and without a debugger:
// a debugger answers the page's leave question itself, so smoke.mjs cannot see this. Extra Electron options go in OPR_ELECTRON_ARGS.
import assert from "node:assert/strict";
import fs from "node:fs";
import {createRequire} from "node:module";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {spawn} from "node:child_process";

const desktop = fileURLToPath(new URL("../", import.meta.url)), electron = createRequire(import.meta.url)("electron");
if (!fs.existsSync(path.join(desktop, "app-dist/studio/index.html"))) throw new Error("Run test/smoke.mjs first, or npm run prepare:app.");
const project = "Save changes to this project?", rest = "Discard work that is not saved?";
const lost = "The project could not be saved because its window does not respond. To leave without saving, close it again and choose Discard.";
const name = "Save Project", open = "Open Project";   // the file dialogs, open for longer than Studio is waited for in the "slow" cases
// [how, unsaved work, answer, questions asked, does the window go, is a file written (or how many devices are in it)]
const cases = [
  ["hang", ["project"], "Save", [project, lost, project], true, false],
  ["slow open, close", ["project"], "Save", [open, project, name], true, true],
  ["slow open, save as", [], "Cancel", [name, open, name], false, 4],   // the file keeps what was in it
  ["slow save, new", [], "Cancel", [name, name], false, 4],   // the blank project is not the one that was saved
  ["close", [], "Discard", [], true, false],
  ["close", ["project"], "Cancel", [project], false, false],
  ["close", ["project"], "Discard", [project], true, false],
  ["close", ["project"], "Save", [project], true, true],
  ["close", ["text"], "Cancel", [rest], false, false],
  ["close", ["text"], "Discard", [rest], true, false],
  ["close", ["text", "project"], "Discard", [project], true, false],
  ["close", ["text", "project"], "Save", [project, rest], false, true],   // the text is not part of the project: asked about by itself
  ["quit", ["project"], "Discard", [project], true, false],
  ["quit", ["text"], "Discard", [rest], true, false],
  ["crash", ["project"], "Save", [project, lost, project], true, false],   // nothing left to save: the second time the answer is Discard
  ["reload", ["text"], "Cancel", [rest], false, false],
  ["reload", ["text"], "Discard", [rest], true, false],
];
const written = (file, how) => fs.existsSync(file) && (/^slow (open, save as|save, new)$/.test(how) ? JSON.parse(fs.readFileSync(file, "utf8")).spec.nodes.length : true);
const run = ([how, work, answer]) => new Promise((resolve, reject) => {
  const folder = fs.mkdtempSync(path.join(tmpdir(), "opr-desktop-close-")), result = path.join(folder, "result.json");
  const child = spawn(electron, [...(process.env.OPR_ELECTRON_ARGS || "").split(" ").filter(Boolean), `--user-data-dir=${path.join(folder, "profile")}`, path.join(desktop, "test/close/driver.mjs")],
    {stdio: ["ignore", "ignore", "pipe"], env: {...process.env, OPR_TEST: "1", OPR_TEST_DIALOG_FILE: path.join(folder, "saved.opr"), OPR_CLOSE_CASE: JSON.stringify({how, work, answer, result})}});
  let errors = ""; child.stderr.on("data", d => { errors += d; });
  const timer = setTimeout(() => child.kill("SIGKILL"), 60000);
  child.on("error", reject);
  child.on("exit", () => {
    clearTimeout(timer);
    try { resolve({...JSON.parse(fs.readFileSync(result, "utf8")), saved: written(path.join(folder, "saved.opr"), how)}); }
    catch { reject(new Error(`${how}, ${work}: no result\n${errors.slice(-1500)}`)); }
    finally { fs.rmSync(folder, {recursive: true, force: true, maxRetries: 5, retryDelay: 200}); }
  });
});
const waiting = [...cases];
await Promise.all([1, 2, 3, 4].map(async () => {
  for (let c; (c = waiting.shift());) {
    const [how, work, answer, asked, gone, saved] = c;
    assert.deepEqual(await run(c), {asked, gone, saved}, `${how} with unsaved ${work.join(" and ") || "nothing"}, answer ${answer}`);
    console.log(`ok ${how} with unsaved ${work.join(" and ") || "nothing"}, answer ${answer}: ${gone ? "goes" : "stays"}${saved ? ", saved" : ""}`);
  }
}));
