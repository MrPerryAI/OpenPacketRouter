// Practice checks in Studio: the editor's drafts, checks following a renamed device, and checks kept in the project.
import test from "node:test";
import assert from "node:assert/strict";
import {cleanCheck, draftFields, moveCheck, errDisabledNow} from "../../studio/src/checkEdit.js";
import {renameNode, removeNode} from "../../studio/src/editor.js";
import {fileToProject, getState, load, projectToFile, setChecks, setMode, specJson, configureDevice} from "../../studio/src/store.js";
import {runPracticeChecks, CHECK_KINDS} from "../../cli/src/checks.js";
import {dumpYaml} from "../../engine/src/yaml.js";

setMode("sim");   // no clock running under node
const spec = {version: 1, name: "Two hosts", nodes: [
  {name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}},
  {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}
], links: [["A:eth0", "B:eth0"]]};
const checks = [
  {type: "ping", text: "A reaches B", from: "A", to: "B", hint: "Cable them."},
  {type: "neighbor", text: "n", device: "B", protocol: "cdp", neighbor: "A"},
  {type: "address", text: "B has an address", device: "B", address: "10.0.0.2/24"},
];

test("a draft keeps only what its kind of check uses", () => {
  assert.deepEqual(cleanCheck({type: "ping", text: " A reaches B ", from: "A", to: " 10.0.0.2 ", reach: true, port: "80", hint: ""}),
    {type: "ping", text: "A reaches B", from: "A", to: "10.0.0.2"});
  assert.deepEqual(cleanCheck({type: "connect", text: "x", from: "A", to: "B", port: "80", reach: false, hint: "h"}),
    {type: "connect", text: "x", from: "A", to: "B", port: 80, reach: false, hint: "h"});
  assert.deepEqual(cleanCheck({type: "address", text: "x", device: "A", port: "", dhcp: false, vlan: "3"}), {type: "address", text: "x", device: "A"});
  assert.equal(cleanCheck({type: "vlan", text: "x", device: "A", vlan: "ten"}).vlan, "ten");   // left for the check's own message
});

test("a hostile check becomes a draft the editor can show", () => {
  const odd = JSON.parse('{"type": {"toString": 1}, "text": {"a": 1}, "from": [1], "to": "B", "port": 80, "reach": false, "__proto__": {"x": 1}}');
  assert.deepEqual(draftFields(odd), {to: "B", port: 80, reach: false});
  for (const bad of [null, 7, "x", []]) assert.deepEqual(draftFields(bad), {});
});

test("checks move up and down and stay in the list", () => {
  assert.deepEqual(moveCheck(["a", "b", "c"], 2, -1), ["a", "c", "b"]);
  assert.deepEqual(moveCheck(["a", "b", "c"], 0, 1), ["b", "a", "c"]);
  assert.deepEqual(moveCheck(["a", "b"], 0, -1), ["a", "b"]);
  assert.deepEqual(moveCheck(["a", "b"], 1, 1), ["a", "b"]);
});

test("renaming a device renames it in the checks", () => {
  const {spec: next} = renameNode({...spec, checks}, "B", "C");
  assert.deepEqual(next.checks.map(c => [c.from, c.to, c.device, c.neighbor]), [["A", "C", undefined, undefined], [undefined, undefined, "C", "A"], [undefined, undefined, "C", undefined]]);
  const odd = renameNode({...spec, checks: "nonsense"}, "B", "C").spec;
  assert.equal(odd.checks, "nonsense");
  assert.doesNotThrow(() => renameNode({...spec, checks: [null, 3]}, "B", "C"));
});

test("checks are saved in the project, kept by configuration changes and removed when the last one goes", () => {
  assert.ok(load(structuredClone(spec), [], "checks", {keepHash: true}));
  setChecks(checks);
  assert.equal(getState().dirty, true);
  assert.deepEqual(JSON.parse(specJson()).checks, checks);
  const file = projectToFile({spec: JSON.parse(specJson()), actions: [], layout: getState().pos});
  assert.deepEqual(fileToProject(file).spec.checks, checks);
  assert.deepEqual(fileToProject(dumpYaml(JSON.parse(specJson()))).spec.checks, checks);
  assert.equal(configureDevice("A", ["interface eth0", "ip address 10.0.0.9 255.255.255.0"]).error, "");
  assert.deepEqual(JSON.parse(specJson()).checks, checks);
  const before = specJson();
  const results = runPracticeChecks(JSON.parse(before));
  assert.equal(results[0].status, "done");
  assert.equal(specJson(), before, "running checks changes nothing");
  setChecks([]);
  assert.equal("checks" in JSON.parse(specJson()), false);
});

test("a project with a broken check still opens", () => {
  const broken = {...spec, checks: [{type: "ping"}, "x"]};
  assert.ok(load(structuredClone(broken), [], "broken", {keepHash: true}));
  assert.deepEqual(getState().errors, []);
});

test("each opened project has its own number, so old results are not shown on a new one", () => {
  load(structuredClone(spec), [], "one", {keepHash: true});
  const first = getState().project;
  load(structuredClone(spec), [], "two", {keepHash: true});
  assert.notEqual(getState().project, first);
});

test("ports that are err-disabled now are named beside the results", () => {
  const live = {SW1: {errdisabled: [{port: "FastEthernet0/8", reason: "psecure-violation"}]}, SW2: {errdisabled: []}};
  const nodes = [{name: "PC", kind: "host"}, {name: "SW1", kind: "switch"}, {name: "SW2", kind: "switch"}];
  assert.deepEqual(errDisabledNow(nodes, name => live[name] ?? {}), ["SW1 FastEthernet0/8"]);
  assert.deepEqual(errDisabledNow(nodes, () => ({})), []);
});

// Every field of every kind of check, sorted once: it either names a device (and follows a rename) or it never does.
const NAMES_NO_DEVICE = new Set(["reach", "refusal", "port", "result", "contains", "state", "event", "topic", "value", "name", "address", "dhcp", "vlan", "set", "vlans", "prefix", "protocol", "via", "group", "under", "line", "exact", "absent", "only", "length", "media", "category", "fiber", "connector", "named", "modules", "module", "unshielded", "down", "rate", "alone", "number", "socket"]);
const naming = () => Object.entries(CHECK_KINDS).flatMap(([type, kind]) => kind.fields.filter(f => f.type === "device" || f.names).map(f => [type, f]));
const written = (f, name) => f.names === "url" ? `http://${name}:8080/page` : name;

test("every field of a check says whether it names a device", () => {
  for (const [type, kind] of Object.entries(CHECK_KINDS)) for (const f of kind.fields)
    assert.notEqual(f.type === "device" || !!f.names, NAMES_NO_DEVICE.has(f.key), `${type}.${f.key}: mark it in cli/src/checks.js, or list it here`);
  for (const wanted of ["device.trigger", "topic.trigger", "ping.to", "lookup.server", "web.url"]) assert.ok(naming().some(([type, f]) => `${type}.${f.key}` === wanted), wanted);
});

test("renaming a device changes every check field that names it, and removing it leaves the check saying so", () => {
  for (const [type, f] of naming()) {
    const s = {...spec, checks: [{type, text: "t", [f.key]: written(f, "A")}]};
    assert.equal(renameNode(s, "A", "Door").spec.checks[0][f.key], written(f, "Door"), `${type}.${f.key}`);
    assert.equal(renameNode(s, "B", "Door").spec.checks[0][f.key], written(f, "A"), `${type}.${f.key}: another device`);
    if (f.type !== "device") continue;
    const gone = removeNode(s, "A").spec;
    assert.equal(gone.checks.length, 1, "the check is kept: a removed device must not make the list shorter");
    assert.notEqual(runPracticeChecks(gone)[0].status, "done", `${type}.${f.key}`);
  }
});

test("the editor adds \"(optional)\" itself, so a field's name does not", () => {
  for (const [type, kind] of Object.entries(CHECK_KINDS)) for (const f of kind.fields)
    assert.ok(!/optional/i.test(f.label) && /^[A-Z]/.test(f.label), `${type}.${f.key}: ${f.label}`);
});

test("suggestions compare cleaned fields, ignoring wording and display options", async () => {
  const {checkKey} = await import("../../studio/src/checkEdit.js");
  const ping = {type:"ping", from:"PC", to:"R"};
  assert.equal(checkKey(ping), checkKey({...ping, reach:true, text:"Try", hint:"Hint", quiet:true, id:1}));
  assert.notEqual(checkKey(ping), checkKey({...ping, reach:false}));
  const peer = {type:"neighbor", device:"A", neighbor:"B", protocol:"ospf"};
  assert.equal(checkKey(peer), checkKey({...peer, device:"B", neighbor:"A"}));
});
