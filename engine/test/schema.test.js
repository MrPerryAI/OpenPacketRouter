// engine/spec.schema.json describes the same format engine/src/spec.js accepts: every node key is in both, and every shipped network
// is valid against the schema with no key the schema does not describe.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {validateSpec, nodeKeys} from "../src/spec.js";

const root = new URL("../../", import.meta.url);
const read = file => JSON.parse(fs.readFileSync(new URL(file, root), "utf8"));
const schema = read("engine/spec.schema.json");
const KINDS = ["switch", "router", "host", "server", "hub",
  "cloud", "modem"];
const obj = v => v !== null && typeof v === "object" && !Array.isArray(v);
const kindOf = v => v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v;

// The part of JSON Schema that this file uses. `seen` is the keys of an object that some applicable schema described.
function check(v, s, at, errors, seen = new Set()) {
  const bad = why => errors.push(`${at}: ${why}`);
  const tried = sub => { const e = [], k = new Set(); check(v, sub, at, e, k); return {ok: !e.length, e, k}; };
  const take = r => { errors.push(...r.e); for (const k of r.k) seen.add(k); };
  if (s.$ref) take(tried(s.$ref.slice(2).split("/").reduce((o, k) => o[k], schema)));
  for (const sub of s.allOf ?? []) take(tried(sub));
  for (const key of ["oneOf", "anyOf"]) if (s[key]) {
    const all = s[key].map(tried), ok = all.filter(r => r.ok);
    if (key === "oneOf" ? ok.length !== 1 : !ok.length) bad(`${ok.length} of ${key} match (${all.flatMap(r => r.e).slice(0, 3).join("; ")})`);
    for (const r of ok) for (const k of r.k) seen.add(k);
  }
  if (s.not && tried(s.not).ok) bad("matches what it must not");
  if (s.if && tried(s.if).ok && s.then) take(tried(s.then));
  if ("const" in s && v !== s.const) bad(`is not ${JSON.stringify(s.const)}`);
  if (s.enum && !s.enum.includes(v)) bad(`${JSON.stringify(v)} is not one of ${s.enum}`);
  if (s.type && ![s.type].flat().some(t => t === kindOf(v) || t === "number" && kindOf(v) === "integer")) return bad(`is not ${s.type}`);
  if (typeof v === "string") {
    if (s.pattern && !new RegExp(s.pattern, "u").test(v)) bad(`${JSON.stringify(v)} does not match ${s.pattern}`);
    if (v.length < (s.minLength ?? 0) || v.length > (s.maxLength ?? Infinity)) bad("has the wrong length");
  }
  if (typeof v === "number" && (v < (s.minimum ?? -Infinity) || v > (s.maximum ?? Infinity) || v <= (s.exclusiveMinimum ?? -Infinity) || s.multipleOf && v % s.multipleOf)) bad(`${v} is out of range`);
  if (Array.isArray(v)) {
    if (v.length < (s.minItems ?? 0) || v.length > (s.maxItems ?? Infinity)) bad("has the wrong number of entries");
    if (s.uniqueItems && new Set(v.map(x => JSON.stringify(x))).size !== v.length) bad("has an entry twice");
    v.forEach((x, i) => { const sub = s.prefixItems?.[i] ?? s.items; if (sub) check(x, sub, `${at}[${i}]`, errors); });
  }
  if (obj(v)) {
    const keys = Object.keys(v);
    for (const k of s.required ?? []) if (!(k in v)) bad(`needs ${k}`);
    for (const [k, need] of Object.entries(s.dependentRequired ?? {})) if (k in v && need.some(x => !(x in v))) bad(`${k} needs ${need}`);
    if (keys.length < (s.minProperties ?? 0) || keys.length > (s.maxProperties ?? Infinity)) bad("has the wrong number of keys");
    for (const k of keys) {
      if (s.propertyNames) check(k, s.propertyNames, `${at} key`, errors);
      if (s.properties && Object.hasOwn(s.properties, k)) { seen.add(k); check(v[k], s.properties[k], `${at}.${k}`, errors); }
      else if (s.additionalProperties === false) bad(`${k} is not allowed`);
      else if (obj(s.additionalProperties)) { seen.add(k); check(v[k], s.additionalProperties, `${at}.${k}`, errors); }
    }
    if (s.unevaluatedProperties === false) for (const k of keys) if (!seen.has(k)) bad(`${k} is not allowed`);
  }
}
// Every object the schema gives a shape to has only keys that the shape names.
function undescribed(v, subs, at, out) {
  const all = [];
  const add = s => {
    if (!s || all.includes(s)) return;
    all.push(s);
    if (s.$ref) add(s.$ref.slice(2).split("/").reduce((o, k) => o[k], schema));
    for (const key of ["allOf", "oneOf", "anyOf"]) for (const x of s[key] ?? []) add(x);
    if (s.then) { const e = []; check(v, s.if, at, e); if (!e.length) add(s.then); }
  };
  subs.forEach(add);
  if (Array.isArray(v)) v.forEach((x, i) => undescribed(x, all.flatMap(s => [s.prefixItems?.[i] ?? s.items].filter(Boolean)), `${at}[${i}]`, out));
  else if (obj(v)) for (const [k, x] of Object.entries(v)) {
    const next = all.flatMap(s => s.properties && Object.hasOwn(s.properties, k) ? [s.properties[k]] : obj(s.additionalProperties) ? [s.additionalProperties] : []);
    if (!next.length && all.some(s => s.properties)) out.push(`${at}.${k}`);
    undescribed(x, next, `${at}.${k}`, out);
  }
}

const files = ["examples", "labs", "validate", "cli/test/fixtures", "engine/test/fixtures"].flatMap(dir =>
  fs.readdirSync(new URL(dir + "/", root), {recursive: true}).filter(f => /\.(json|opr)$/.test(f)).map(f => `${dir}/${f}`));
const specs = files.flatMap(file => {
  const data = read(file), spec = data?.nodes ? data : data?.spec ?? data?.project?.spec;
  return spec?.nodes && spec.links && validateSpec(spec).ok ? [{file, spec}] : [];
});

test("every shipped and test network is valid against the schema, with no key it does not describe", () => {
  assert.ok(specs.length > 100, `${specs.length} networks`);
  const problems = [];
  for (const {file, spec} of specs) {
    const errors = [], unknown = [];
    check(spec, schema, "$", errors);
    undescribed(spec, [schema], "$", unknown);
    problems.push(...errors.map(e => `${file} ${e}`), ...unknown.map(k => `${file} ${k} is not in the schema`));
  }
  assert.deepEqual(problems.slice(0, 40), []);
});

// The schema of a node, for one kind: its own properties and those of the `allOf` branches that apply to the kind.
const kindProperties = kind => {
  const node = schema.$defs.node, out = new Set(Object.keys(node.properties));
  for (const branch of node.allOf) {
    const want = branch.if.properties.kind;
    if (want.const !== kind && !want.enum?.includes(kind)) continue;
    const then = branch.then.$ref ? schema.$defs[branch.then.$ref.split("/").pop()] : branch.then;
    for (const k of Object.keys(then.properties)) out.add(k);
  }
  return out;
};

test("the schema and the engine know the same node keys", () => {
  for (const kind of KINDS) for (const k of nodeKeys(kind)) assert.ok(kindProperties(kind).has(k), `a ${kind}'s "${k}" is missing from the schema`);
  const accepted = new Set(KINDS.flatMap(nodeKeys)), described = new Set(KINDS.flatMap(k => [...kindProperties(k)]));
  assert.deepEqual([...described].filter(k => !accepted.has(k)), [], "in the schema, not in the engine");
});

const propertyNames = new Set();
(function walk(s) {
  if (Array.isArray(s)) s.forEach(walk);
  else if (obj(s)) { for (const k of Object.keys(s.properties ?? {})) propertyNames.add(k); Object.values(s).forEach(walk); }
})(schema);
const source = fs.readdirSync(new URL("engine/src/", root)).filter(f => f.endsWith(".js")).map(f => fs.readFileSync(new URL(`engine/src/${f}`, root), "utf8")).join("\n");
const checked = ["spec.js", "telephony.js"].map(f => fs.readFileSync(new URL(`engine/src/${f}`, root), "utf8")).join("\n");

test("the settings inside a block are the same too", () => {
  // the lists of allowed keys that spec.js and telephony.js check against
  const lists = [...checked.matchAll(/!\[("[A-Za-z0-9]+"(?:, ?"[A-Za-z0-9]+")*)\]\.includes\((?:k|x|kk)\)/g)].flatMap(m => JSON.parse(`[${m[1]}]`));
  assert.ok(lists.length > 80, `${lists.length} keys found`);
  assert.deepEqual([...new Set(lists)].filter(k => !propertyNames.has(k)), [], "accepted by the engine, not in the schema");
  assert.deepEqual([...propertyNames].filter(k => !new RegExp(`\\b${k}\\b`).test(source)), [], "in the schema, unknown to the engine");
});

test("new blocks reject a key or a value the engine would reject", () => {
  const router = extra => ({version: 1, nodes: [{name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/24"}, ...extra}], links: []});
  for (const extra of [{tunnels: {Tunnel0: {sauce: "eth0"}}}, {crypto: {isakmp: {policies: {10: {encryption: "rot13"}}}}}, {telephony: {maxDn: "two"}},
    {eigrp: {asn: 0, networks: ["eth0"]}}, {firewall: {zonez: {}}}]) {
    assert.ok(!validateSpec(router(extra)).ok, JSON.stringify(extra));
    const errors = [];
    check(router(extra), schema, "$", errors);
    assert.ok(errors.length, `the schema takes ${JSON.stringify(extra)}`);
  }
});

test("a saved configuration's waiting settings are in the schema", () => {
  const saved = schema.$defs.startupConfig.oneOf[1].properties;
  assert.deepEqual(Object.keys(saved).sort(), ["node", "pending", "ports"]);
});
