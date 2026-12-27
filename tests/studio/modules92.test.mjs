import test from "node:test";
import assert from "node:assert/strict";
import * as editor from "../../studio/src/editor.js";
test("module edits preserve the original and protect used ports", () => {
  const spec = {nodes:[{name:"R",kind:"router",model:"R4331"}],links:[]};
  const fitted = editor.fitModule(spec,"R",2,"serial");
  assert.deepEqual(editor.fitModule(fitted,"R",2,""),spec);
  fitted.nodes[0].clockRate = {"Serial0/2/1":64000};
  assert.throws(()=>editor.fitModule(fitted,"R",2,"gigabit"),/Serial0\/2\/1/);
});

test("factory ports start shut, can be replaced, and cables prevent removal", () => {
  const spec = editor.addNode({nodes:[],links:[]},"router","R","R4331");
  const fitted = editor.fitModule(spec,"R",1,"gigabit");
  assert.ok(fitted.nodes[0].shutdown.includes("GigabitEthernet0/1/0"));
  assert.deepEqual(editor.fitModule(fitted,"R",1,"serial"),spec);
  fitted.links.push(["R:GigabitEthernet0/1/0","PC:Fa0"]);
  assert.throws(()=>editor.fitModule(fitted,"R",1,"empty"),/GigabitEthernet0\/1\/0/);
});

test("undo and redo restore module ports in the running network and saved project", async () => {
  globalThis.window = {addEventListener() {}, __oprManualClock:true};
  globalThis.location = {hash:"", pathname:"/", search:"", href:"http://x/"};
  globalThis.localStorage = {getItem:()=>null, setItem() {}, removeItem() {}};
  const store = await import("../../studio/src/store.js");
  store.load(editor.addNode({nodes:[],links:[]},"router","R","R4321"));
  const hasPort = () => !!store.liveNetwork().node("R").ifaces["GigabitEthernet0/2/0"];
  store.edit(editor.fitModule(store.getState().spec,"R",2,"gigabit"));
  assert.ok(hasPort());
  store.undoLast();
  assert.ok(!hasPort());
  store.redoLast();
  assert.ok(hasPort());
  const saved = JSON.parse(store.specJson());
  store.load(saved);
  assert.ok(hasPort());
  assert.ok(store.edit(editor.fitModule(store.getState().spec,"R",2,"empty")));
  assert.ok(!hasPort());
});
