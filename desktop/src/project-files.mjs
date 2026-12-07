import fs from "node:fs";
import {randomUUID} from "node:crypto";
import {actionsPath} from "./paths.mjs";

export const MAX_FILE = 24 * 1024 * 1024;
export const PROJECT_FORMAT = "opr-project";

function readText(file) {
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > MAX_FILE) throw new Error("Could not open this file. Choose a file no larger than 24 MiB.");
  return fs.readFileSync(file, "utf8");
}

const isProject = text => {
  try { return JSON.parse(text)?.format === PROJECT_FORMAT; } catch { return false; }
};

/** Read a file for Studio. A one-file project is passed through as text; Studio validates it. A plain spec (JSON or YAML) is
 *  passed as text too, with the `.actions.json` beside it when there is one. Studio does the parsing and the checks. */
export function readProjectFile(file) {
  const text = readText(file);
  if (isProject(text)) return {bundled: true, text};
  if (/\.opr$/i.test(file)) return {bundled: false, text};   // not a valid project: Studio reports why
  try { return {bundled: false, text, actionsText: readText(actionsPath(file))}; }
  catch (error) { if (error.code === "ENOENT") return {bundled: false, text}; throw error; }
}

/** Write one project file (the text Studio produced with projectToFile) through a temporary file, so a failure keeps the old one. */
export function writeProjectFile(file, contents) {
  if (typeof contents !== "string" || Buffer.byteLength(contents) > MAX_FILE) throw new Error("Could not save this project. Project files must be no larger than 24 MiB.");
  if (!isProject(contents)) throw new Error("Could not save this project. Try again from Studio.");
  const stat = fs.lstatSync(file, {throwIfNoEntry: false});
  if (stat && !stat.isFile()) throw new Error("Could not save here. Choose a file name in a writable folder.");
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(temp, contents, {flag: "wx", mode: 0o600});
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, {force: true}); }
}
