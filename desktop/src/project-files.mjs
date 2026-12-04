import fs from "node:fs";
import {randomUUID} from "node:crypto";
import {actionsPath, specFormat} from "./paths.mjs";
import {parseData, dumpYaml} from "../app-dist/engine/src/yaml.js";
import {validateSpec, validateActions} from "../app-dist/engine/src/spec.js";

export const MAX_FILE = 24 * 1024 * 1024;

export function checkProject(spec, actions) {
  const validation = validateSpec(spec);
  if (!validation.ok) throw new Error(validation.errors.map(e => `Spec ${e.path}: ${e.message}`).join("\n"));
  const script = validateActions(actions, spec);
  if (!script.ok) throw new Error(script.errors.map(e => `Actions ${e.path}: ${e.message}`).join("\n"));
}

function readText(file) {
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > MAX_FILE) throw new Error("Choose a regular file no larger than 24 MiB.");
  return fs.readFileSync(file, "utf8");
}

export function readProject(file) {
  const spec = parseData(readText(file), file);
  let actions = [];
  try { actions = JSON.parse(readText(actionsPath(file))); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  checkProject(spec, actions);
  return {spec, actions};
}

const json = value => JSON.stringify(value, null, 2) + "\n";

function stage(file, content) {
  if (Buffer.byteLength(content) > MAX_FILE) throw new Error("Project files must be no larger than 24 MiB.");
  const temp = file + "." + randomUUID() + ".tmp";
  try { fs.writeFileSync(temp, content, {flag: "wx", mode: 0o600}); }
  catch (error) { fs.rmSync(temp, {force: true}); throw error; }
  return temp;
}

function checkDestination(file) {
  const stat = fs.lstatSync(file, {throwIfNoEntry: false});
  if (stat && !stat.isFile()) throw new Error("The save destination must be a regular file.");
  return stat;
}

export function writeProject(file, {spec, actions}) {
  checkProject(spec, actions);
  if (!specFormat(file)) throw new Error("Choose a JSON or YAML spec filename.");
  const sidecar = actionsPath(file);
  checkDestination(file);
  const oldSidecar = checkDestination(sidecar);
  const specText = specFormat(file) === "yaml" ? dumpYaml(spec) : json(spec);
  const staged = stage(file, specText);
  let stagedActions, backup, installedActions = false;
  try {
    if (actions.length) stagedActions = stage(sidecar, json(actions));
    if (oldSidecar) {
      const temp = sidecar + "." + randomUUID() + ".bak";
      fs.renameSync(sidecar, temp);
      backup = temp;
    }
    if (stagedActions) {
      fs.renameSync(stagedActions, sidecar);
      installedActions = true;
    }
    fs.renameSync(staged, file);
  } catch (error) {
    if (installedActions) fs.rmSync(sidecar, {force: true});
    if (backup) {
      fs.renameSync(backup, sidecar);
      backup = null;
    }
    throw error;
  } finally {
    fs.rmSync(staged, {force: true});
    if (stagedActions) fs.rmSync(stagedActions, {force: true});
  }
  if (backup) fs.rmSync(backup, {force: true});
}
