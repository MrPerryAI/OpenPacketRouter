// A ping typed into a network with a broadcast storm: the page gets its turn between the requests, and every action recorded has a result,
// so that opening the project again or running it again does not run an unanswered probe without a bound.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const storage = new Map();
globalThis.localStorage = new Proxy({getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k)}, {
  ownKeys: () => [...storage.keys()], getOwnPropertyDescriptor: () => ({enumerable: true, configurable: true})});
globalThis.window = {addEventListener: () => {}, __oprManualClock: true};
globalThis.location = {hash: "", pathname: "/", search: "", href: "http://x/"};
const store = await import("../../studio/src/store.js");
const read = file => JSON.parse(readFileSync(new URL(`../../examples/loop-no-stp/${file}.json`, import.meta.url)));
const session = () => store.getState().sessions.get("PC1");
const until = async done => { for (let i = 0; i < 2000 && !done(); i++) await new Promise(r => setTimeout(r, 5)); assert.ok(done(), "it ended"); };
const open = () => { assert.ok(store.load(read("spec"), [], "loop")); };

test("console ping in a storm: the prompt is busy between four requests, each ends as a recorded timeout", async () => {
  open();
  store.runInConsole("PC1", "ping 10.0.0.2");
  assert.equal(session().cli.busy, true, "the command returned before the four requests ran");
  let turns = 0; const other = setInterval(() => turns++, 0);
  await until(() => !session().cli.busy);
  clearInterval(other);
  assert.ok(turns >= 3, `${turns} turns for other work`);
  assert.match(session().log, /4 sent, 0 answered/);
  const actions = store.getState().sim.actions.filter(a => a.action.do === "ping");
  assert.equal(actions.length, 4);
  assert.ok(actions.every(a => !a.pending && a.result && !a.result.ok), JSON.stringify(actions.map(a => a.result)));
});

test("Ctrl-Shift-6 stops the requests of a storm ping", async () => {
  open();
  store.runInConsole("PC1", "ping 10.0.0.2");
  assert.ok(store.consoleAbort("PC1"));
  await new Promise(r => setTimeout(r, 30));
  assert.equal(store.getState().actions.length, 0);
});

test("console traceroute in a storm says the network is too busy after one hop's wait", async () => {
  open();
  store.runInConsole("PC1", "traceroute 10.0.0.2");
  await until(() => !session().cli.busy);
  assert.match(session().log, /too busy/);
  assert.equal(store.getState().actions.length, 1);
});

test("Add PDU in a storm: ping, udp, tcp and http are put on the network at once and end with a result as time passes", () => {
  open();
  for (const proto of ["ping", "udp", "tcp", "http"]) {
    const before = store.getState().sim.actions.length;
    assert.ok(store.addPdu({src: "PC1", dst: "10.0.0.2", proto, port: 80}), proto);
    for (let i = 0; i < 200 && store.getState().sim.actions[before].pending; i++) store.fastForward(1);
    const record = store.getState().sim.actions[before];
    assert.ok(!record.pending && record.result && !record.result.ok, `${proto}: ${record.summary}`);
  }
});

test("opening another project ends a storm ping: nothing of it lands in the new one", async () => {
  open();
  store.runInConsole("PC1", "ping 10.0.0.2");
  assert.ok(store.load({version: 1, nodes: [{name: "X", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}], links: []}, [], "other"));
  await new Promise(r => setTimeout(r, 30));
  assert.deepEqual(store.getState().actions, []);
});

test("a healthy lab whose VLANs use different cables is no storm: the ping runs at once", () => {
  assert.ok(store.load(JSON.parse(readFileSync(new URL("../../examples/pvst-load-sharing/spec.json", import.meta.url))), [], "pvst"));
  store.fastForward(90);
  store.runInConsole("A10", "ping 10.0.10.2");
  assert.ok(!store.getState().sessions.get("A10").cli.busy);
  assert.match(store.getState().sessions.get("A10").log, /4 sent, 4 answered/);
});
