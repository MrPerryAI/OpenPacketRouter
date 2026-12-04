import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import fs from "node:fs";
import {tmpdir} from "node:os";
import {actionsPath, assetPath, fileArgument, projectName, recentFiles, specFormat, windowOptions} from "../src/paths.mjs";
import {readProjectFile, writeProjectFile} from "../src/project-files.mjs";

const root = path.resolve("test-root");
const fromRoot = file => path.join(root, file);

test("recent specs are ordered, validated, deduplicated and capped", () => {
  const files = Array.from({length: 13}, (_, i) => fromRoot(`lab${i}.spec.json`));
  assert.deepEqual(recentFiles([null, "relative.yaml", fromRoot("lab.actions.json"), ...files], files[4]),
    [files[4], ...files.filter(file => file !== files[4])].slice(0, 10));
  assert.deepEqual(recentFiles({invalid: true}), []);
});

test("window geometry is restored only with a reachable title bar", () => {
  const displays = [
    {workArea: {x: -1280, y: 0, width: 1280, height: 820}},
    {workArea: {x: 0, y: 20, width: 1440, height: 880}},
  ];
  const bounds = {x: -1000, y: 100, width: 1000, height: 700};
  assert.deepEqual(windowOptions({bounds}, displays), bounds);
  const defaults = {width: 1320, height: 880};
  assert.deepEqual(windowOptions({bounds}, displays.slice(1)), defaults);
  assert.deepEqual(windowOptions({bounds: {...bounds, height: Infinity}}, displays), defaults);
  assert.deepEqual(windowOptions({bounds: {...bounds, y: -70}}, displays), defaults);
});

test("assets stay under the bundle root", () => {
  assert.equal(assetPath(root, "/"), fromRoot("index.html"));
  assert.equal(assetPath(root, "/examples/a%20lab/spec.json"), fromRoot(path.join("examples", "a lab", "spec.json")));
  for (const attack of ["/../LICENSE", "/%2e%2e/LICENSE", "/foo%2f..%2f..%2fLICENSE",
    "/foo%5c..%5cLICENSE", "/%00", "/%ZZ", "/C:/Windows/file", "relative"]) {
    assert.equal(assetPath(root, attack), null, attack);
  }
});

test("plain and spec extensions map to the same actions filename", () => {
  for (const file of ["lab.json", "lab.spec.json", "lab.yaml", "lab.spec.YML"]) {
    assert.equal(actionsPath(fromRoot(file)), fromRoot("lab.actions.json"));
  }
  assert.equal(specFormat("foo.actions.json"), null);
  assert.equal(specFormat("foo.yml"), "yaml");
  assert.equal(projectName("foo"), "foo.opr-project.json");
  assert.equal(projectName("foo.opr-project.json"), "foo.opr-project.json");
  assert.throws(() => projectName("foo.actions.json"));
  assert.throws(() => projectName("foo.yaml"));
  assert.throws(() => projectName("foo.zip"));
  assert.equal(fileArgument(["--opr-dev", "lab.spec.YML"], root), fromRoot("lab.spec.YML"));
});

const project = JSON.stringify({format: "opr-project", version: 1, spec: {version: 1, nodes: [], links: []}, actions: [], layout: {}});

test("a one-file project is written whole and read back as the same text", () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "opr-project-"));
  try {
    const file = path.join(dir, "lab.opr-project.json");
    writeProjectFile(file, project);
    assert.deepEqual(readProjectFile(file), {bundled: true, text: project});
    assert.deepEqual(fs.readdirSync(dir), ["lab.opr-project.json"]);   // no actions sidecar, no temporary file left
    assert.throws(() => writeProjectFile(file, "{}"), /did not supply a project file/);
    assert.equal(fs.readFileSync(file, "utf8"), project);   // a refused write keeps the old file
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test("a plain spec opens with the actions file beside it when there is one", () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "opr-project-"));
  try {
    const spec = path.join(dir, "lab.spec.json"), yaml = path.join(dir, "other.yaml"), bare = path.join(dir, "bare.json");
    fs.writeFileSync(spec, '{"version":1,"nodes":[],"links":[]}');
    fs.writeFileSync(yaml, "version: 1\nnodes: []\nlinks: []\n");
    fs.writeFileSync(bare, '{"version":1,"nodes":[],"links":[]}');
    fs.writeFileSync(path.join(dir, "lab.actions.json"), "[]");
    assert.deepEqual(readProjectFile(spec), {bundled: false, text: '{"version":1,"nodes":[],"links":[]}', actionsText: "[]"});
    assert.deepEqual(readProjectFile(yaml), {bundled: false, text: "version: 1\nnodes: []\nlinks: []\n"});
    assert.equal(readProjectFile(bare).actionsText, undefined);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});
