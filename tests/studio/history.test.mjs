// Undo, redo, delete, copy and paste of devices and their settings.
import test from "node:test";
import {runPracticeChecks} from "../../cli/src/checks.js";
import assert from "node:assert/strict";
import {removeNode, renameNode} from "../../studio/src/editor.js";

const storage = new Map();
globalThis.localStorage = new Proxy({getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k)}, {
  ownKeys: () => [...storage.keys()], getOwnPropertyDescriptor: () => ({enumerable: true, configurable: true})});
globalThis.window = {addEventListener: () => {}, __oprManualClock: true};
globalThis.location = {hash: "", pathname: "/", search: "", href: "http://x/"};
const store = await import("../../studio/src/store.js");
const {getState, load, deviceCli, rerun, appendAction, deleteNode, moveNode, undoLast, redoLast, select, copyDevice, pasteDevice, newBlankProject, answerReplacement, addDevice, liveNetwork} = store;

const start = {version: 1, name: "history", nodes: [
  {name: "R1", kind: "router", model: "R2", ifaces: {"GigabitEthernet0/0": "10.0.0.1/24"}},
  {name: "PC1", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.2/24"}},
], links: [["PC1:FastEthernet0", "R1:GigabitEthernet0/0"]]};

const type = (name, lines) => {
  const cli = deviceCli(name), out = [];
  for (const line of lines) { const r = cli.exec(line); out.push(r.output || ""); if (r.changed) rerun(); }
  cli.close();
  return out;
};
const shows = name => type(name, ["enable", "show running-config", "show startup-config"]).slice(1);
const macs = name => Object.values(liveNetwork().node(name).ifaces).map(i => i.mac).filter(Boolean);

test("a test ping is not an undo step, and undo leaves the actions alone", () => {
  load(start, [], "history");
  moveNode("PC1", {x: 120, y: 130});
  assert.ok(appendAction({do: "ping", src: "PC1", dst: "10.0.0.1"}));
  assert.equal(getState().past.length, 1);
  assert.ok(undoLast());
  assert.notDeepEqual(getState().pos.PC1, {x: 120, y: 130});
  assert.equal(getState().actions.length, 1);
  assert.equal(getState().past.length, 0);
});

test("undoing a delete gives back a configured router: saved and unsaved settings, addresses, cable and actions", () => {
  load(start, [], "history");
  type("R1", ["enable", "configure terminal", "hostname Edge", "enable secret Tall-ladder-19", "end", "write memory", "configure terminal", "banner motd #Saved later#", "end"]);
  appendAction({do: "ping", src: "PC1", dst: "10.0.0.1"});
  appendAction({do: "ping", src: "R1", dst: "10.0.0.2"});
  const before = {shows: shows("R1"), macs: macs("R1"), links: getState().spec.links, actions: getState().actions};
  select("R1");
  deleteNode("R1");
  assert.equal(getState().spec.nodes.length, 1);
  assert.ok(undoLast());
  assert.deepEqual(shows("R1"), before.shows);
  assert.deepEqual(macs("R1"), before.macs);
  assert.deepEqual(getState().spec.links, before.links);
  assert.deepEqual(getState().actions, before.actions);
  assert.ok(redoLast());
  assert.equal(getState().spec.nodes.length, 1);
});

test("a console setting is one undo step, on the running network too", () => {
  load(start, [], "history");
  const before = shows("R1")[0];
  type("R1", ["enable", "configure terminal", "interface GigabitEthernet0/0", "ip address 10.0.0.9 255.255.255.0", "end"]);
  assert.ok(undoLast());
  assert.equal(shows("R1")[0], before);
  assert.ok(redoLast());
  assert.match(shows("R1")[0], /10\.0\.0\.9/);
});

test("a pasted router has the settings, its own name and its own hardware addresses, also after a reload", () => {
  load(start, [], "history");
  type("R1", ["enable", "configure terminal", "banner motd #Copy me#", "end", "write memory"]);
  select("R1");
  assert.ok(copyDevice());
  assert.ok(pasteDevice());
  const name = getState().selected;
  assert.notEqual(name, "R1");
  assert.match(shows(name)[0], /Copy me/);
  assert.match(shows(name)[1], /Copy me/);
  assert.ok(!macs(name).some(m => macs("R1").includes(m)));
  type(name, ["enable", "reload", ""]);
  assert.ok(!macs(name).some(m => macs("R1").includes(m)));
  assert.match(shows(name)[0], /Copy me/);
});

test("New asks first when a change is not saved", () => {
  load(start, [], "history");
  addDevice("host");
  newBlankProject();
  assert.ok(getState().replacement);
  answerReplacement(false);
  assert.equal(getState().spec.nodes.length, 3);
});

test("a copy of a device whose hostname is its name is called by its new name", () => {
  load({...start, nodes: [{...start.nodes[0], hostname: "R1"}, start.nodes[1]]}, [], "history");
  select("R1");
  assert.ok(copyDevice());
  assert.ok(pasteDevice());
  const {spec, selected} = getState();
  assert.equal(spec.nodes.at(-1).hostname, selected);
});

test("a switch whose port settings need its cables is refused in plain words", () => {
  load({version: 1, name: "plain", nodes: [{name: "SW1", kind: "switch", stormControl: {p1: {broadcast: {rate: "8kbit", burst: 400}}}}, start.nodes[1]], links: [["SW1:p1", "PC1:FastEthernet0"]]}, [], "plain");
  select("SW1");
  assert.ok(copyDevice());
  assert.equal(pasteDevice(), false);
  assert.deepEqual(getState().errors, ["SW1 cannot be copied: it has port settings that need its cables."]);
  assert.equal(getState().spec.nodes.length, 2);
});

test("undo of something else keeps what a device saved, and saving is not a step of its own", () => {
  load(start, [], "history");
  type("R1", ["enable", "configure terminal", "interface g0/1", "ip address 10.0.5.1 255.255.255.0", "no shutdown", "end"]);
  const steps = getState().past.length;
  type("R1", ["enable", "write memory"]);
  assert.equal(getState().past.length, steps);
  moveNode("PC1", {x: 120, y: 130});
  assert.ok(undoLast());
  while (undoLast());
  const [running, saved] = shows("R1");
  assert.doesNotMatch(running, /10\.0\.5\.1/);
  assert.match(saved, /10\.0\.5\.1/);
  while (redoLast());
  assert.match(shows("R1")[0], /10\.0\.5\.1/);
  assert.match(shows("R1")[1], /10\.0\.5\.1/);
});

test("a run of nudges is one step, and so is a pasted configuration", () => {
  load(start, [], "history");
  moveNode("R1", {x: 300, y: 300});
  for (let i = 1; i <= 120; i++) moveNode("PC1", {x: 100 + i, y: 130});
  assert.equal(getState().past.length, 2);
  assert.ok(undoLast());
  assert.deepEqual(getState().pos.R1, {x: 300, y: 300});
  store.openConsole("R1");
  store.runInConsole("R1", "enable");
  const before = getState().past.length, text = ["configure terminal", ...Array.from({length: 120}, (_, i) => `ip route 172.16.${i}.0 255.255.255.0 10.0.0.2`), "end", ""].join("\n");
  store.pasteCommands({clipboardData: {getData: () => text}, preventDefault() {}, currentTarget: {value: "", selectionStart: 0, selectionEnd: 0}}, () => {}, "R1");
  assert.equal(getState().spec.nodes[0].routes.length, 120);
  assert.equal(getState().past.length, before + 1);
  assert.ok(undoLast());
  assert.equal(getState().spec.nodes[0].routes?.length ?? 0, 0);
});

test("undoing a rename keeps what the device saved under its new name", () => {
  load(start, [], "history");
  type("R1", ["enable", "configure terminal", "banner motd #Room 5#", "end"]);
  const mac = macs("R1");
  assert.ok(store.editField(getState().spec.nodes[0], "name", "EDGE"));
  assert.deepEqual(macs("EDGE"), mac);
  type("EDGE", ["enable", "write memory"]);
  assert.ok(undoLast());
  assert.match(shows("R1")[1], /Room 5/);
});

for (const action of ["restart", "power off"]) {
  test("Undo " + action + " keeps the preceding move", () => {
    load(start, [], "history");
    store.openConsole("R1");
    const send = line => store.runInConsole("R1", line);
    ["enable", "configure terminal", "hostname Edge", "end"].forEach(send);
    const original = getState().pos.PC1;
    moveNode("PC1", {x: 180, y: 150});
    const moved = getState().pos.PC1;
    if (action === "restart") ["reload", "no", ""].forEach(send);
    else { store.switchPower("R1"); store.answerPower("discard"); }
    assert.equal(getState().undoDelete?.button, "Undo " + action);
    assert.ok(undoLast());
    assert.equal(getState().spec.nodes[0].hostname, "Edge");
    assert.deepEqual(getState().pos.PC1, moved);
    assert.ok(undoLast());
    assert.deepEqual(getState().pos.PC1, original);
    assert.equal(getState().spec.nodes[0].hostname, "Edge");
  });
}

test("undo delete restores an unfinished DHCP pool", () => {
  load(start, [], "history");
  type("R1", ["enable", "configure terminal", "ip dhcp pool LAN", "default-router 10.0.0.1", "end"]);
  assert.match(shows("R1")[0], /ip dhcp pool LAN\s+default-router 10\.0\.0\.1/);
  deleteNode("R1");
  assert.ok(undoLast());
  assert.match(shows("R1")[0], /ip dhcp pool LAN\s+default-router 10\.0\.0\.1/);
});

for (const command of ["reload\nno\n\n", "power off\nno\n\n"]) {
  test("a pasted " + command.trim().split("\n")[0] + " has its own undo step", () => {
    load(start, [], "history");
    moveNode("PC1", {x: 180, y: 150});
    store.openConsole("R1");
    const text = "enable\nconfigure terminal\nhostname Edge\nend\n" + command;
    store.pasteCommands({clipboardData: {getData: () => text}, preventDefault() {}, currentTarget: {value: "", selectionStart: 0, selectionEnd: 0}}, () => {}, "R1");
    assert.ok(getState().undoDelete);
    assert.ok(undoLast());
    assert.equal(getState().spec.nodes[0].hostname, "Edge");
    assert.ok(undoLast());
    assert.equal(getState().spec.nodes[0].hostname, undefined);
    assert.deepEqual(getState().pos.PC1, {x: 180, y: 150});
    assert.ok(undoLast());
  });
}

test("Undo power off after power on leaves the hostname and move as separate steps", () => {
  load(start, [], "history");
  const original = getState().pos.PC1;
  moveNode("PC1", {x: 180, y: 150});
  type("R1", ["enable", "configure terminal", "hostname Edge", "end"]);
  store.switchPower("R1");
  store.answerPower("discard");
  store.switchPower("R1");
  assert.equal(getState().undoDelete.button, "Undo power off");
  assert.ok(undoLast());
  assert.equal(getState().spec.nodes[0].hostname, "Edge");
  assert.ok(undoLast());
  assert.equal(getState().spec.nodes[0].hostname, undefined);
  assert.deepEqual(getState().pos.PC1, {x: 180, y: 150});
  assert.ok(undoLast());
  assert.deepEqual(getState().pos.PC1, original);
});

test("wide groups paste into an empty project and move together in one undo", () => {
  const layout = {PC1: {x: -5000, y: 8000}, R1: {x: 3000, y: -700}};
  load(start, [], "wide", {layout});
  store.selectAll();
  copyDevice();
  load({...start, nodes: [], links: []});
  assert.ok(pasteDevice());
  assert.deepEqual(getState().pos, layout);
  moveNode("PC1", {x: -4990, y: 8000});
  assert.equal(getState().pos.R1.x, 3010);
  undoLast();
  assert.deepEqual(getState().pos, layout);
});

test("recover null autosave coordinates without accepting broken project files", () => {
  load({...start, nodes: [], links: []});
  const contents = store.projectToFile({spec: start, layout: {PC1: {x: 1, y: null}, R1: {x: 2, y: null}}});
  assert.throws(() => store.fileToProject(contents), /layout/);
  store.restoreAutosave({contents, label: "Recovered"});
  for (const name of ["PC1", "R1"]) {
    const p = getState().pos[name];
    assert.ok(Number.isFinite(p?.x) && Number.isFinite(p?.y));
  }
});

test("cut preserves a named router, only a second paste makes a copy", () => {
  load({...start, nodes: [{...start.nodes[0], name: "HQ", hostname: "West"}], links: [], checks: [{type: "address", text: "HQ address", device: "HQ", port: "GigabitEthernet0/0", address: "10.0.0.1/24"}]});
  const before = JSON.parse(store.specJson()).nodes;
  select("HQ");
  assert.ok(store.cutDevice());
  assert.ok(pasteDevice());
  assert.deepEqual(JSON.parse(store.specJson()).nodes, before);
  assert.equal(runPracticeChecks(JSON.parse(store.specJson()))[0].status, "done");
  assert.ok(pasteDevice());
  assert.deepEqual(getState().spec.nodes.map(n => n.name), ["HQ", "R1"]);
});

const hq = {...start, nodes: [{...start.nodes[0], name: "HQ"}], links: []};

test("undoing the paste of a cut device and pasting again keeps its name", () => {
  load(hq, [], "cut");
  const before = JSON.parse(store.specJson()).nodes;
  select("HQ");
  assert.ok(store.cutDevice());
  assert.ok(pasteDevice());
  undoLast();
  assert.deepEqual(getState().spec.nodes, []);
  assert.ok(pasteDevice());
  assert.deepEqual(JSON.parse(store.specJson()).nodes, before);   // the same hardware addresses too
});

test("a cut device keeps its name in a project where its addresses are already in use", () => {
  load(hq, [], "from");
  const node = JSON.parse(store.specJson()).nodes[0];
  select("HQ");
  assert.ok(store.cutDevice());
  load({...hq, nodes: [{...node, name: "Other"}]}, [], "to");
  assert.ok(pasteDevice(), getState().errors.join());
  assert.deepEqual(getState().spec.nodes.map(n => n.name), ["Other", "HQ"]);
  const [other, back] = JSON.parse(store.specJson()).nodes;
  assert.notDeepEqual(back.macs, other.macs);
});

test("no paste stores a position that is not a number", () => {
  const at = y => ({layout: {PC1: {x: 0, y}, R1: {x: 90, y}}});
  load(start, [], "low", at(-1e308));
  store.selectAll();
  copyDevice();
  load(start, [], "high", at(1e308));
  pasteDevice();
  for (const p of Object.values(getState().pos)) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), JSON.stringify(p));
});

test("a cut phone takes a new address only where its own is in use", () => {
  const phone = {name: "Desk", kind: "host", model: "IP-PHONE", mac: "02:50:00:00:00:10"};
  load({...start, nodes: [phone], links: []}, [], "from");
  select("Desk");
  assert.ok(store.cutDevice());
  load({...start, nodes: [{...phone, name: "Other"}], links: []}, [], "to");
  assert.ok(pasteDevice(), getState().errors.join());
  const [other, back] = JSON.parse(store.specJson()).nodes;
  assert.equal(back.name, "Desk");
  assert.notEqual(back.mac, other.mac);
});

test("opening an autosave with lost positions keeps the devices that still have one", () => {
  load({...start, nodes: [], links: []});
  const contents = store.projectToFile({spec: start, layout: {PC1: {x: 111, y: 222}, R1: {x: 2, y: null}}});
  store.restoreAutosave({contents, label: "Recovered"});
  if (getState().replacement) answerReplacement(true);
  assert.deepEqual(getState().pos.PC1, {x: 111, y: 222});
  const at = getState().pos.R1;
  assert.ok(Number.isFinite(at.x) && Number.isFinite(at.y) && Math.hypot(at.x - 111, at.y - 222) >= 90);
});

test("cut and delete explain lost steps only when steps were removed", () => {
  for (const cut of [false, true]) {
    load(start, [], "history");
    appendAction({do: "ping", src: "PC1", dst: "10.0.0.1"});
    select("PC1");
    if (cut) store.cutDevice();
    else deleteNode("PC1");
    assert.match(getState().deleteMsg, /Removed 1 action too.*Undo/);
    undoLast();
    assert.equal(getState().actions.length, 1);
    deleteNode("R1");
    assert.doesNotMatch(getState().deleteMsg, /action/);
  }
});

test("a cable event goes with its device, and follows a new name", () => {
  const spec = {version: 1, nodes: [{name: "A", kind: "host"}, {name: "AB", kind: "host"}], links: [["A:eth0", "AB:eth0"]]};
  const actions = [{do: "link", end: "A:eth0", up: false}, {do: "link", end: "AB:eth0", up: false}, {do: "ping", src: "AB", dst: "10.0.0.1"}];
  assert.deepEqual(removeNode(spec, "A", actions).actions, actions.slice(1));
  assert.deepEqual(renameNode(spec, "A", "Z", actions).actions.map(a => a.end), ["Z:eth0", "AB:eth0", undefined]);
});

const listed = () => store.listedActions(getState()).map(r => r.action.do);
const rename = (name, to) => assert.ok(store.editField(getState().spec.nodes.find(n => n.name === name), "name", to));

test("the Actions list follows delete, undo and redo", () => {
  load(start, [], "history");
  appendAction({do: "ping", src: "PC1", dst: "10.0.0.1"});
  assert.deepEqual(listed(), ["ping"]);
  deleteNode("PC1");
  assert.deepEqual(listed(), []);
  undoLast();
  assert.deepEqual(listed(), ["ping"]);
  redoLast();
  assert.deepEqual(listed(), []);
});

test("a rename or a new start time keeps an action listed, and a later delete still removes it", () => {
  load(start, [], "history");
  appendAction({do: "ping", src: "PC1", dst: "10.0.0.1"});
  assert.ok(store.setActionAt(0, "5"));
  assert.deepEqual(listed(), ["ping"]);
  rename("PC1", "Desk");
  assert.deepEqual(listed(), ["ping"]);
  undoLast();
  assert.deepEqual(listed(), ["ping"]);
  redoLast();
  assert.deepEqual(listed(), ["ping"]);
  deleteNode("Desk");
  assert.deepEqual(listed(), []);
  undoLast();
  assert.deepEqual(listed(), ["ping"]);
});

test("actions still waiting to start go with a deleted device, and Undo lets them run", () => {
  const script = [{do: "ping", src: "PC1", dst: "10.0.0.1"}, {do: "link", end: "PC1:FastEthernet0", up: false, at: 200}];
  load(start, script, "history");
  const waiting = () => getState().sim.waiting.map(w => w.action.do);
  assert.deepEqual(waiting(), ["ping", "link"]);
  deleteNode("PC1");
  assert.deepEqual(waiting(), []);
  assert.equal(getState().sim.scheduled, 0);
  undoLast();
  assert.deepEqual(getState().actions, script);
  assert.deepEqual(waiting(), ["ping", "link"]);
  redoLast();
  assert.deepEqual(getState().actions, []);
  assert.deepEqual(waiting(), []);
  undoLast();
  assert.deepEqual(waiting(), ["ping", "link"]);
  const net = liveNetwork();
  net.run(net.time + 300);
  rerun();
  assert.deepEqual(listed(), ["ping", "link"]);
  assert.deepEqual(waiting(), []);
});

test("selecting a device clears the wall highlight and vice versa", () => {
  load(start);
  store.selectWall(0);
  select("PC1");
  assert.equal(getState().selWall, null);
  store.selectWall(0);
  assert.equal(getState().selected, null);
  store.selectCable({kind: "link", i: 0});
  assert.equal(getState().selWall, null);
});

test("undo and redo keep a cable event with its device", () => {
  load(start, [], "history");
  const event = {do: "link", end: "PC1:FastEthernet0", up: false, at: 60};
  const ends = () => getState().actions.map(a => a.end).join();
  appendAction(event);
  assert.equal(ends(), "PC1:FastEthernet0");
  deleteNode("PC1");
  assert.equal(ends(), "");
  undoLast();
  assert.equal(ends(), "PC1:FastEthernet0");
  redoLast();
  assert.equal(ends(), "");
  undoLast();
  assert.ok(store.editField(getState().spec.nodes.find(n => n.name === "PC1"), "name", "Desk"));
  assert.equal(ends(), "Desk:FastEthernet0");
  undoLast();
  assert.equal(ends(), "PC1:FastEthernet0");
  redoLast();
  assert.equal(ends(), "Desk:FastEthernet0");
});
