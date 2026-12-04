import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {actionsPath, assetPath, fileArgument, recentFiles, saveName, specFormat, windowOptions} from "../src/paths.mjs";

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
  assert.equal(saveName("foo", "yaml"), "foo.spec.yaml");
  assert.equal(saveName("foo.spec.json", "yaml"), "foo.spec.json");
  assert.throws(() => saveName("foo.actions.json", "json"));
  assert.throws(() => saveName("foo.zip", "json"));
  assert.equal(fileArgument(["--opr-dev", "lab.spec.YML"], root), fromRoot("lab.spec.YML"));
});
