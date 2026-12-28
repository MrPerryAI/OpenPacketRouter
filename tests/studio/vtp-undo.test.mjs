// Undo and Redo on a network whose switches learn VLANs from each other (VTP): what is learned is no step of the student's.
import test from "node:test";
import assert from "node:assert/strict";

const storage = new Map();
globalThis.localStorage = new Proxy({getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k)}, {
  ownKeys: () => [...storage.keys()], getOwnPropertyDescriptor: () => ({enumerable: true, configurable: true})});
globalThis.window = {addEventListener: () => {}, __oprManualClock: true};
globalThis.location = {hash: "", pathname: "/", search: "", href: "http://x/"};
const store = await import("../../studio/src/store.js");
const {getState, load, deviceCli, rerun, moveNode, undoLast, redoLast, liveNetwork} = store;

const sw = (name, mode, ports, extra = {}) => ({name, kind: "switch", vlans: Object.fromEntries(ports.map(p => [p, {trunk: "all"}])), vtp: {mode, domain: "lab", ...extra.vtp}, ...(extra.vlanDb ? {vlanDb: extra.vlanDb} : {})});
const start = {version: 1, name: "vtp", nodes: [
  sw("S1", "server", ["fa0/2"], {vtp: {revision: 2}, vlanDb: {10: {name: "sales"}, 20: {}}}),
  sw("S2", "client", ["fa0/1", "fa0/2"]),
  sw("S3", "server", ["fa0/1"]),
], links: [["S1:fa0/2", "S2:fa0/1"], ["S2:fa0/2", "S3:fa0/1"]]};

const wait = () => store.api.advance(15);
const type = (name, ...lines) => {
  const cli = deviceCli(name);
  for (const line of ["enable", "configure terminal", ...lines, "end"]) { const r = cli.exec(line); assert.doesNotMatch(r.output || "", /^%/m, line); if (r.changed) rerun(); }
  cli.close();
};
/** The VLANs each switch has, in the project and on the running network (they must agree). */
const vlans = () => Object.fromEntries(getState().spec.nodes.map(n => {
  const project = Object.entries(n.vlanDb ?? {}).map(([id, v]) => `${id}${v.name ? ` ${v.name}` : ""}`).join(", ");
  const running = liveNetwork().node(n.name).vlanDb.list().filter(v => v.id > 1 && v.id < 1002).map(v => v.name.startsWith("VLAN") ? `${v.id}` : `${v.id} ${v.name}`).join(", ");
  assert.equal(running, project, `${n.name}: project and network`);
  return [n.name, project];
}));
const all = text => ({S1: text, S2: text, S3: text});
const open = () => { load(structuredClone(start), [], "vtp"); wait(); };

test("opening a project whose switches learn VLANs makes no undo step and leaves it saved", () => {
  open();
  assert.deepEqual(vlans(), all("10 sales, 20"));
  assert.equal(getState().past.length, 0);
  assert.equal(getState().dirty, false);
});

for (const [what, lines, after] of [["a new VLAN", ["vlan 30"], "10 sales, 20, 30"], ["a renamed VLAN", ["vlan 10", "name marketing"], "10 marketing, 20"]]) {
  test(`Undo takes back ${what} on every switch, and Redo brings it back`, () => {
    open();
    type("S1", ...lines); wait();
    assert.deepEqual(vlans(), all(after));
    assert.equal(getState().past.length, 1, "one step: the student's");
    assert.ok(undoLast()); wait();
    assert.deepEqual(vlans(), all("10 sales, 20"));
    assert.equal(getState().past.length, 0);
    wait();
    assert.deepEqual(vlans(), all("10 sales, 20"), "not learned again");
    assert.ok(redoLast()); wait();
    assert.deepEqual(vlans(), all(after));
    assert.equal(getState().past.length, 1);
    assert.equal(getState().future.length, 0);
  });
}

test("Undo at once, before the other switches have heard, and two changes in turn", () => {
  open();
  type("S1", "vlan 30");
  assert.ok(undoLast()); wait();
  assert.deepEqual(vlans(), all("10 sales, 20"));
  type("S1", "vlan 30"); wait();
  type("S1", "vlan 40"); wait();
  assert.ok(undoLast()); wait();
  assert.deepEqual(vlans(), all("10 sales, 20, 30"));
  assert.ok(undoLast()); wait();
  assert.deepEqual(vlans(), all("10 sales, 20"));
});

test("Undo of an unrelated change keeps what was learned", () => {
  open();
  type("S1", "vlan 30"); wait();
  const was = getState().pos.S3;
  moveNode("S3", {x: was.x + 80, y: was.y + 40});
  wait();
  assert.ok(undoLast()); wait();
  assert.deepEqual(getState().pos.S3, was);
  assert.deepEqual(vlans(), all("10 sales, 20, 30"));
  type("S2", "hostname MIDDLE"); wait();
  assert.ok(undoLast()); wait();
  assert.deepEqual(vlans(), all("10 sales, 20, 30"));
  assert.equal(getState().past.length, 1);
  assert.ok(undoLast()); wait();
  assert.deepEqual(vlans(), all("10 sales, 20"));
});

test("after vlan.dat was deleted on a client, the first Undo takes back the VLAN then added on the server", () => {
  open();
  const cli = deviceCli("S2");
  cli.exec("enable");
  for (const line of ["delete vlan.dat", "", ""]) { const r = cli.exec(line); if (r.changed) rerun(); }
  cli.close();
  assert.equal(getState().past.length, 1, "the deletion");
  type("S1", "vlan 30"); wait();
  assert.deepEqual(vlans(), all("10 sales, 20, 30"));
  assert.equal(getState().past.length, 2);
  assert.ok(undoLast()); wait();
  assert.deepEqual(vlans(), all("10 sales, 20"));
});

test("two changes on two servers with no time between: undoing the second leaves every switch with the first", () => {
  open();
  type("S1", "vlan 30");
  type("S3", "vlan 40");
  wait();
  assert.ok(undoLast()); wait();
  assert.deepEqual(vlans(), all("10 sales, 20, 30"));
  assert.ok(undoLast()); wait();
  assert.deepEqual(vlans(), all("10 sales, 20"));
});
