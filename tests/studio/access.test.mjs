// What a student who cannot see the screen is told, and a saved or shared lab keeping its guide. The parts that need a browser
// are in tests/studio/access.mjs (run by the smoke test).
import test from "node:test";
import assert from "node:assert/strict";

const storage = new Map(), files = new Map(), asked = [];
let held = null;   // set to keep the next guide waiting
globalThis.localStorage = new Proxy({getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k)}, {
  ownKeys: () => [...storage.keys()], getOwnPropertyDescriptor: () => ({enumerable: true, configurable: true})});
globalThis.window = {addEventListener() {}, __oprManualClock: true, __oprWarmStart: true};
globalThis.location = {hash: "", pathname: "/", search: "", href: "http://x/"};
globalThis.history = {replaceState() {}, state: null};
globalThis.document = {baseURI: "http://x/", querySelectorAll: () => []};
globalThis.fetch = async url => {
  const path = new URL(url).pathname;
  asked.push(path);
  if (held && path.endsWith(".md")) await held;
  const body = files.get(path);
  return {ok: body !== undefined, status: body === undefined ? 404 : 200, headers: {get: () => "text/plain"},
    text: async () => body, json: async () => JSON.parse(body)};
};
const store = await import("../../studio/src/store.js");
const {addPdu, answerReplacement, closeTab, consoleEnter, fileToProject, getState, load, loadShareHash, newBlankProject, openConsole, openDesktopProject,
  closeConsole, projectToFile, saveProject, setMode, shareHash, switchTab} = store;

const spec = {version: 1, name: "Two PCs", nodes: [
  {name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}},
  {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}},
], links: [["A:eth0", "B:eth0"]]};
const layout = {A: {x: 100, y: 300}, B: {x: 300, y: 300}};
files.set("/examples/two-pcs/spec.json", JSON.stringify(spec));
files.set("/docs/labs/two-pcs.md", "# Two PCs\n\nOn A, run `ping 10.0.0.2`.\n\nOn B, run `ping 10.0.0.1`.\n");
getState().examples = [{id: "two-pcs", title: "Two PCs", spec: "http://x/examples/two-pcs/spec.json"}];

const wait = (ms = 30) => new Promise(r => setTimeout(r, ms));
const clean = () => { getState().dirty = false; storage.clear(); held = null; };
async function openText(text, name = "work.opr") {
  clean();
  globalThis.window.oprDesktop = {openProject: async () => ({text, name})};
  await openDesktopProject();
  delete globalThis.window.oprDesktop;
  await wait();
}
const file = (more = {}, net = spec) => projectToFile({spec: net, layout, id: "lab:two-pcs", ...more});

// ---------------------------------------------------------------- the guide of a built-in lab

test("a saved lab shows its guide again, is still the student's file, and saves the same bytes", async () => {
  const net = {...spec, nodes: [{...spec.nodes[0], ifaces: {eth0: "10.0.0.9/24"}}, spec.nodes[1]]};
  // the first save pins the devices' MAC addresses, as it always did; from then on the bytes stay
  await openText(file({}, net));
  let text = null;
  globalThis.window.oprDesktop = {saveProject: async t => { text = t; return true; }};
  await saveProject();
  await openText(text);
  assert.match(getState().guide ?? "", /data-cmd="ping 10\.0\.0\.2"/);
  assert.equal(getState().labValue, "", "the Lab list keeps (your file)");
  assert.equal(getState().spec.nodes[0].ifaces.eth0, "10.0.0.9/24", "the lab is not loaded over the student's work");
  let written = null;
  globalThis.window.oprDesktop = {saveProject: async t => { written = t; return true; }};
  await saveProject();
  delete globalThis.window.oprDesktop;
  assert.equal(written, text);
});

test("a teacher's instructions win over the lab's guide", async () => {
  await openText(file({}, {...spec, instructions: "Do this instead."}));
  assert.equal(getState().guide, null);
});

test("only a lab in the Lab list is looked for", async () => {
  for (const id of ["lab:elsewhere", "lab:two-pcs-x", "two-pcs"]) {
    asked.length = 0;
    await openText(file({id}));
    assert.equal(getState().guide, null, id);
    assert.deepEqual(asked, [], id);
  }
  asked.length = 0;
  await openText(file().replace("lab:two-pcs", "lab:../../x"));
  assert.equal(getState().guide, null);
  assert.deepEqual(asked, []);
});

test("run buttons are only for devices that are still there", async () => {
  const net = {...spec, nodes: [spec.nodes[0], {...spec.nodes[1], name: "Renamed"}], links: [["A:eth0", "Renamed:eth0"]]};
  await openText(file({layout: {A: layout.A, Renamed: layout.B}}, net));
  const guide = getState().guide ?? "";
  assert.match(guide, /data-device="A"/);
  assert.doesNotMatch(guide, /data-device="B"|data-cmd="ping 10\.0\.0\.1"/);
  assert.match(guide, /ping 10\.0\.0\.1/, "the command itself is still in the text");
});

test("a guide that arrives late does not appear in the next project", async () => {
  let release;
  clean();
  held = new Promise(r => { release = r; });
  load(spec, [], "", {id: "lab:two-pcs", layout});
  await wait();
  newBlankProject(); answerReplacement(true);
  release(); held = null;
  await wait();
  assert.equal(getState().guide, null);
});

test("a shared lab has its guide, and its own recovery copies", async () => {
  clean();
  load(spec, [], "", {id: "lab:two-pcs", layout});
  const hash = await shareHash();
  newBlankProject(); answerReplacement(true);
  clean();
  await loadShareHash(hash);
  await wait();
  assert.match(getState().guide ?? "", /data-device="A"/);
  let written = null;
  globalThis.window.oprDesktop = {saveProject: async t => { written = t; return true; }};
  await saveProject();
  delete globalThis.window.oprDesktop;
  const {id} = fileToProject(written, {includeId: true});
  assert.match(id, /^lab:two-pcs:.+/, "not the id the opener's own copy of the lab saves recovery under");
  await openText(written);
  assert.match(getState().guide ?? "", /data-device="A"/, "and the guide comes back from that file too");
});

test("a shared lab keeps its guide over plain http, where the browser has no randomUUID", async t => {
  clean(); load(spec, [], "Two PCs", {layout, id: "lab:two-pcs"});
  const hash = await shareHash();
  t.mock.method(globalThis.crypto, "randomUUID", () => undefined);
  newBlankProject(); answerReplacement(true);
  clean();
  await loadShareHash(hash);
  let written = null;
  globalThis.window.oprDesktop = {saveProject: async t => { written = t; return true; }};
  await saveProject();
  delete globalThis.window.oprDesktop;
  assert.match(fileToProject(written, {includeId: true}).id ?? "", /^lab:two-pcs:.+/);
  await openText(written);
  assert.match(getState().guide ?? "", /data-device="A"/);
});

test("a question a command asks is announced, an ordinary prompt is not", async () => {
  const {listen} = await import("../../studio/src/announce.js");
  const heard = [], stop = listen(text => heard.push(text)), settle = () => wait(300);
  clean(); load({version: 1, nodes: [{name: "R1", kind: "router"}], links: []}, [], "", {layout: {R1: {x: 1, y: 1}}}); setMode("realtime");
  openConsole("R1");
  for (const line of ["enable", "configure terminal", "enable secret Tall-ladder-19", "end", "disable"]) consoleEnter(line);
  await settle(); heard.length = 0;
  consoleEnter("enable");
  await settle();
  assert.match(heard.join("\n"), /Password:/);
  heard.length = 0;
  consoleEnter("Tall-ladder-19");
  await settle();
  assert.doesNotMatch(heard.join("\n"), /Tall|R1#/);
  heard.length = 0;
  consoleEnter("reload");
  await settle();
  assert.match(heard.join("\n"), /\[(yes\/no|confirm)\]/);
  closeTab("R1"); stop();
});

test("the boot monitor's prompt is not announced after every command", async () => {
  const {listen} = await import("../../studio/src/announce.js");
  const heard = [], stop = listen(text => heard.push(text));
  clean(); load({version: 1, nodes: [{name: "S1", kind: "switch", model: "S2960"}], links: []}, [], "", {layout: {S1: {x: 1, y: 1}}}); setMode("realtime");
  openConsole("S1");
  for (const line of ["enable", "reload", "", "break"]) consoleEnter(line);
  assert.match(getState().sessions.get("S1").cli.prompt(), /^switch:/);
  await wait(300); heard.length = 0;
  consoleEnter("flash_init");
  await wait(300);
  assert.doesNotMatch(heard.join("\n"), /switch:/);
  closeTab("S1"); stop();
});

test("a damaged project file is refused without parser text", async () => {
  clean(); load(spec, [], "", {layout});
  for (const [text, name] of [["{\"format\": \"opr-project\",", "cut.opr"], ["just words\nmore words: [", "Text.OPR"]]) {
    await openText(text, name);
    const [message] = getState().errors;
    assert.match(message, /That file is not a project, network file or actions file/);
    assert.doesNotMatch(message, /line \d|expected|got|words/);
  }
});

// ---------------------------------------------------------------- what is announced

test("long output is cut, keeping its start and end", async () => {
  const {spoken} = await import("../../studio/src/announce.js");
  assert.equal(spoken("one\n\ntwo\n"), "one\ntwo");
  const long = spoken(Array.from({length: 100}, (_, i) => `line ${i + 1}`).join("\n"));
  assert.match(long, /^line 1\n/);
  assert.match(long, /line 100$/);
  assert.match(long, /\n84 lines are left out here\. Read them on the screen\.\n/);
  assert.ok(spoken("x".repeat(9000)).length < 1500);
});

test("new console output is announced once, without the typed line; opening and switching are silent", async () => {
  const {listen} = await import("../../studio/src/announce.js");
  const heard = [];
  const stop = listen(text => heard.push(text));
  const settle = () => wait(300);
  clean(); load(spec, [], "", {layout}); setMode("realtime");
  await settle(); heard.length = 0;
  openConsole("A"); openConsole("B"); switchTab("A");
  await settle();
  assert.deepEqual(heard, []);
  consoleEnter("ping 10.0.0.2");
  await settle();
  assert.equal(heard.length, 1, JSON.stringify(heard));
  assert.match(heard[0], /bytes from|Reply|packets/i);
  assert.doesNotMatch(heard[0], /[>#]\s*ping 10\.0\.0\.2/);
  heard.length = 0;
  switchTab("B");
  await settle();
  assert.deepEqual(heard, []);
  closeConsole();
  consoleEnter("ping 10.0.0.2", "A");
  await settle();
  assert.deepEqual(heard, [], "a console nobody is looking at is not read out");
  closeTab("A"); closeTab("B"); stop();
});

test("the result of a test packet is announced, loading a project is not", async () => {
  const {listen} = await import("../../studio/src/announce.js");
  const heard = [];
  const stop = listen(text => heard.push(text));
  for (const mode of ["realtime", "sim"]) {
    clean(); setMode(mode); load(spec, [{do: "ping", src: "A", dst: "10.0.0.2"}], "", {layout});
    await wait(300); heard.length = 0;
    addPdu({src: "A", dst: "10.0.0.2", destination: "B", proto: "ping"});
    store.api.advance(5);
    await wait(300);
    assert.equal(heard.length, 1, `${mode}: ${JSON.stringify(heard)}`);
    assert.match(heard[0], /Reply from 10\.0\.0\.2/, mode);
  }
  stop();
});
