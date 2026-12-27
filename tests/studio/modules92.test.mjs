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

// ---- saved copies of the settings (review 94): every one must still boot after a module change

let loaded;
async function studio() {
  globalThis.window ||= {addEventListener() {}, __oprManualClock:true};
  globalThis.location ||= {hash:"", pathname:"/", search:"", href:"http://x/"};
  globalThis.localStorage ||= {getItem:()=>null, setItem() {}, removeItem() {}};
  return loaded ||= await import("../../studio/src/store.js");
}
const {shortName} = await import("../../engine/src/models.js");
const G = "GigabitEthernet", S = "Serial";
// The slot each model is tested in, and the port a card gives there
const MODELS = {R1941:1, R2911:1, R4321:2, R4331:1};
const portOf = (model, card) => {
  const at = `0/${MODELS[model]}/0`;
  return card === "serial" ? S + at : G + at;
};
async function router(model, card) {
  const store = await studio();
  store.load(editor.addNode({nodes:[],links:[]},"router","R",model));
  const slot = MODELS[model];
  const cli = () => store.deviceCli("R");
  const node = () => store.getState().spec.nodes[0];
  const t = {
    store, slot, node,
    change: c => assert.ok(store.changeModule("R", slot, c), store.getState().errors.join()),
    type(...lines) { const r = store.configureDevice("R", lines); assert.ok(!r.error, r.error); },
    exec(...lines) { const c = cli(); c.exec("enable"); return lines.map(l => c.exec(l).output).join("\n"); },
    save() { t.exec("write memory"); },
    reload() {
      const c = cli(); c.exec("enable");
      let out = c.exec("reload").output;
      for (let i = 0; i < 3 && /save|confirm/i.test(out); i++) out = c.exec(/save/i.test(out) ? "no" : "").output;
      assert.doesNotMatch(out, /Cannot|not a port/);
    },
    cycle() {
      store.switchPower("R");
      if (store.getState().powerAsk) store.answerPower("discard");
      assert.ok(node().powerOff, store.getState().errors.join());
      store.switchPower("R");
      assert.ok(!node().powerOff, store.getState().errors.join());
    },
    reopen() { assert.ok(store.load(JSON.parse(store.specJson()))); },
    isDown(port) {
      const short = shortName(port), table = t.exec("show ip interface brief");
      const row = table.split("\n").find(l => l.startsWith(short + " "));
      assert.equal(row?.split(/\s+/)[3], "down", `${port} is shut down\n${table}`);
    },
    boots(port) {
      t.reload(); if (port) t.isDown(port);
      t.cycle(); if (port) t.isDown(port);
      t.reopen(); t.cycle(); if (port) t.isDown(port);
    },
  };
  if (card) t.change(card);
  return t;
}

for (const model of Object.keys(MODELS)) {
  test(`${model}: add, replace and remove after write memory`, async () => {
    const t = await router(model);
    t.save();
    for (const card of ["gigabit","serial","gigabit"]) {
      t.change(card);
      t.boots(portOf(model, card));
      t.save();
      t.boots(portOf(model, card));
    }
    t.change("empty");
    t.boots();
    assert.doesNotMatch(t.exec("show startup-config"), new RegExp(`0/${t.slot}/`));
  });

  test(`${model}: one typed command, save the project, reopen`, async () => {
    const t = await router(model);
    t.type("hostname Edge");
    t.reopen();
    t.change("gigabit");
    t.reopen();
    t.cycle();
    t.isDown(portOf(model, "gigabit"));
    t.reload();
  });

  test(`${model}: fit after erasing the saved settings, and in password recovery`, async () => {
    const t = await router(model);
    t.save();
    t.exec("erase startup-config", "");
    t.change("gigabit");
    t.boots(portOf(model, "gigabit"));
    t.save();
    t.type("config-register 0x2142");
    t.reload();
    t.change("serial");
    t.boots(portOf(model, "serial"));
    t.type("config-register 0x2102");
    t.boots(portOf(model, "serial"));
  });

  test(`${model}: saved settings of a module's port stop its removal`, async () => {
    const t = await router(model, "gigabit"), port = portOf(model, "gigabit");
    t.type(`interface ${port}`, "ip address 10.0.0.1 255.255.255.0");
    t.save();
    t.type(`interface ${port}`, "no ip address");
    const before = t.store.specJson();
    assert.throws(() => t.store.changeModule("R", t.slot, "empty"),
      {message:`The saved configuration has settings for ${port}: ip address 10.0.0.1 255.255.255.0. Enter write memory, or erase the saved configuration, before removing the module.`});
    assert.equal(t.store.specJson(), before);
    t.save();
    t.change("empty");
    t.boots();
  });

  test(`${model}: undo and redo keep the saved settings bootable`, async () => {
    const t = await router(model);
    t.type("hostname Edge");
    t.save();
    // (MAC addresses stay reserved once given out, engine/src/macs.js: they are not settings)
    const settings = () => { const {macsUsed, ...spec} = JSON.parse(t.store.specJson()); return JSON.stringify({...spec, nodes: spec.nodes.map(({macs, ...n}) => n)}); };
    const start = settings();
    t.change("gigabit");
    const fitted = settings();
    t.store.undoLast();
    assert.equal(settings(), start);
    t.store.redoLast();
    assert.equal(settings(), fitted);
    t.save();
    t.store.undoLast();
    assert.ok(!t.node().startupConfig.node.shutdown.includes(portOf(model, "gigabit")));
    t.store.redoLast();
    assert.ok(t.node().startupConfig.node.shutdown.includes(portOf(model, "gigabit")));
    t.store.undoLast();
    t.boots();
  });
}

test("undo is refused while the saved settings use the port it would take away", async () => {
  const t = await router("R2911", "gigabit"), port = portOf("R2911", "gigabit");
  t.type(`interface ${port}`, "ip address 10.0.0.1 255.255.255.0");
  t.save();
  t.type(`interface ${port}`, "no ip address");
  t.store.undoLast();   // the typed lines
  t.store.undoLast();
  while (t.store.getState().past.length && t.node().modules) {
    const n = t.store.getState().past.length;
    t.store.undoLast();
    if (t.store.getState().past.length === n) break;
  }
  assert.ok(t.node().modules, "the module stays");
  assert.match(t.store.getState().errors.join(), /saved configuration has settings/);
  t.boots();
});

test("an unsaved DHCP pool survives a module change", async () => {
  const t = await router("R4321");
  t.type("ip dhcp pool P", "default-router 10.0.0.1");
  t.save();
  t.change("gigabit");
  t.reload();
  t.isDown(portOf("R4321", "gigabit"));
  assert.match(t.exec("show startup-config"), /default-router 10\.0\.0\.1/);
  t.change("empty");
  t.reload();
  assert.doesNotMatch(t.exec("show ip interface brief"), /(Gi|Se)0\/2\/0/);
});

test("a module change keeps consoles open with their text", async () => {
  const t = await router("R2911");
  t.store.openConsole("R");
  const session = t.store.getState().sessions.get("R"), text = session.log;
  t.change("gigabit");
  assert.equal(t.store.getState().sessions.get("R"), session);
  assert.equal(session.log, text);
  assert.equal(t.store.getState().console, "R");
  session.cli.exec("enable");
  assert.match(session.cli.exec("show ip interface brief").output, /Gi0\/1\/0/);
});

test("a console left in a removed port says so once and goes back to configuration mode", async () => {
  for (const [enter, last] of [["interface g0/1/0", "no cdp enable"], ["interface g0/1/0", "ip ospf cost 5"], ["interface g0/1/0", "description Left"], ["interface range g0/0, g0/1/0", "no cdp enable"]]) {
    const t = await router("R2911");
    t.change("gigabit");
    t.store.openConsole("R");
    const {cli} = t.store.getState().sessions.get("R");
    for (const line of ["enable", "configure terminal", enter]) cli.exec(line);
    t.change("empty");
    const before = JSON.stringify(t.store.exportState?.() ?? t.store.getState().spec);
    assert.equal(cli.exec(last).output, "% GigabitEthernet0/1/0 is no longer on R: its module was removed. Choose another interface.", last);
    assert.equal(JSON.stringify(t.store.exportState?.() ?? t.store.getState().spec), before);
    assert.equal(cli.mode, "config");
    assert.doesNotMatch(cli.exec("do show running-config").output, /0\/1\/0/);
    assert.equal(cli.exec("interface g0/0").output, "");
  }
});

test("exit and end leave a removed port without a message", async () => {
  for (const [word, mode] of [["exit", "config"], ["end", "priv"]]) {
    const t = await router("R2911");
    t.change("gigabit");
    t.store.openConsole("R");
    const {cli} = t.store.getState().sessions.get("R");
    for (const line of ["enable", "configure terminal", "interface g0/1/0"]) cli.exec(line);
    t.change("empty");
    assert.doesNotMatch(cli.exec(word).output, /%  ?Gig/);
    assert.equal(cli.mode, mode);
  }
});

test("a practice check that names a module port stops its removal", async () => {
  const store = await studio();
  for (const check of [
    {type:"port",device:"R",port:"g0/1/0",state:"down",text:"The new port is down"},
    {type:"config",device:"R",under:"interface GigabitEthernet0/1/0",line:"ip address",text:"The new port has an address"},
  ]) {
    store.load({nodes:[{name:"R",kind:"router",model:"R1941",modules:{1:"gigabit"}}],links:[],checks:[check]});
    assert.throws(() => store.changeModule("R", 1, "empty"),
      {message:`A practice check uses GigabitEthernet0/1/0: "${check.text}". Change or remove that check before removing the module.`});
  }
});

test("a bad modules value says which of the model, the slot or the card is wrong", async () => {
  const {validateSpec} = await import("../../engine/src/spec.js");
  const say = (model, modules) => validateSpec({nodes:[{name:"R",kind:"router",model,modules}],links:[]}).errors.map(e => e.message).join(" ");
  assert.match(say("R2", {1:"serial"}), /model R2 has no module slots/);
  assert.match(say("R1941", {2:"serial"}), /R1941 has no slot 2\. Its slot is 1\./);
  assert.match(say("R2911", {4:"serial"}), /R2911 has no slot 4\. Its slots are 1, 2 and 3\./);
  assert.match(say("R1941", {1:"Gigabit"}), /slot 1 cannot take "Gigabit"\. Choose serial, gigabit or empty\./);
  assert.match(say("R1941", []), /list each slot with its module/);
});

test("a practice check stops the removal however its line names the port", async () => {
  const store = await studio();
  const load = check => store.load({nodes:[{name:"R",kind:"router",model:"R1941",modules:{1:"gigabit"}}],links:[],checks:[{type:"config",device:"R",text:"Uses the port",...check}]});
  for (const check of [
    {line:"passive-interface g0/1/0"},
    {under:"router ospf 1", line:"passive-interface GigabitEthernet 0/1/0"},
    {line:"ip route 0.0.0.0 0.0.0.0 gi0/1/0"},
    {line:"ip nat inside source list 1 interface g0/1/0 overload"},
    {under:"interface range g0/1/0 - 1", line:"no shutdown"},
    {under:"int range g0/0, g0/1/0-1", line:"no shutdown"},
  ]) {
    load(check);
    assert.throws(() => store.changeModule("R", 1, "empty"), /A practice check uses GigabitEthernet0\/1\/0/, JSON.stringify(check));
  }
  for (const check of [{line:"hostname serial"}, {line:"hostname g"}, {line:"media-type serial"}, {line:"ip route 0.0.0.0 0.0.0.0 g0/0"}, {under:"interface g0/0", line:"description gigabit uplink 1"}]) {
    load(check);
    assert.ok(store.changeModule("R", 1, "empty"), JSON.stringify(check));
  }
});

test("undo that stops at the saved settings says so and what to do, and goes on afterwards", async () => {
  const t = await router("R2911", "gigabit"), port = portOf("R2911", "gigabit");
  t.type(`interface ${port}`, "ip address 10.0.0.1 255.255.255.0");
  t.save();
  t.type(`interface ${port}`, "no ip address");
  for (let i = 0; i < 5 && !t.store.getState().errors.join().includes("Undo"); i++) t.store.undoLast();
  assert.equal(t.store.getState().errors.join(), `Undo could not go further. The saved configuration has settings for ${port} on R. Clear them and save, or erase the saved configuration, then try again.`);
  assert.ok(t.node().modules);
  t.exec("erase startup-config", "");
  while (t.store.getState().past.length && t.node().modules) assert.ok(t.store.undoLast(), t.store.getState().errors.join());
  assert.ok(!t.node().modules);
});

test("an added IPv6 address on a removed port leaves the actions, and Undo brings it back", async () => {
  const t = await router("R2911", "gigabit"), port = portOf("R2911", "gigabit");
  const spec = JSON.parse(t.store.specJson());
  t.store.load(spec);
  const actions = [{do:"addr6", src:"R", iface:port, address:"2001:db8::1/64"}, {do:"addr6", src:"R", iface:"GigabitEthernet0/0", address:"2001:db8:1::1/64"}];
  assert.ok(t.store.edit(t.store.getState().spec, actions));
  const ifaces = () => t.store.getState().actions.map(a => a.iface);
  t.change("empty");
  assert.deepEqual(ifaces(), ["GigabitEthernet0/0"]);
  assert.match(t.store.getState().errors.join(), /1 action\(s\) no longer fit/);
  t.store.undoLast();
  assert.deepEqual(ifaces(), [port, "GigabitEthernet0/0"]);
  t.store.redoLast();
  assert.deepEqual(ifaces(), ["GigabitEthernet0/0"]);
});

for (const typed of [false, true]) test(`fit then remove leaves the project as it was${typed ? ", after typed settings" : ""}`, async () => {
  const t = await router("R2911"), port = portOf("R2911", "gigabit");
  if (typed) { t.type("hostname Edge"); t.save(); }
  const before = t.store.specJson(), mac = () => t.node().macs[port];
  t.change("gigabit");
  const first = mac();
  assert.ok(first);
  t.change("empty");
  assert.equal(t.store.specJson(), before);
  t.store.undoLast();
  assert.equal(mac(), first);
  t.store.redoLast();
  assert.equal(t.store.specJson(), before);
  t.change("gigabit");
  assert.equal(mac(), first);
  t.store.undoLast();
  t.store.redoLast();
  assert.equal(mac(), first);
});

// ---- the refusal says what to clear (brief 96, fault 1)

const refusal = (t, card = "empty") => { try { t.store.moduleChange("R", t.slot, card); } catch (e) { return e.message; } assert.fail("not refused"); };

/** Two R4321 with a serial cable typed with a clock rate in the cable dialog, then the cable deleted. */
async function uncabled() {
  const store = await studio();
  let spec = editor.addNode({nodes:[],links:[]},"router","R","R4321");
  spec = editor.addNode(spec,"router","T","R4321");
  spec = editor.addLink(spec,"R","T","Serial0/1/0","Serial0/1/0",{cable:"serial",dce:"R:Serial0/1/0",clockRate:64000});
  store.load(spec);
  store.deleteLink(0);
  return store;
}

test("a clock rate left by a deleted cable is named, with write memory, and doing that is enough", async () => {
  const store = await uncabled(), t = {store, slot:1};
  assert.equal(refusal(t), "Serial0/1/0 still has settings: clock rate 64000. Remove them on the interface, then enter write memory.");
  assert.ok(!store.configureDevice("R", ["interface s0/1/0","no clock rate"]).error);
  assert.equal(refusal(t), "The saved configuration has settings for Serial0/1/0: clock rate 64000. Enter write memory, or erase the saved configuration, before removing the module.");
  const cli = store.deviceCli("R"); cli.exec("enable"); cli.exec("write memory"); cli.close();
  assert.ok(store.changeModule("R", 1, "empty"), store.getState().errors.join());
});

test("with the saved configuration erased, the refusal does not ask for write memory", async () => {
  const store = await uncabled();
  const cli = store.deviceCli("R"); cli.exec("enable"); cli.exec("erase startup-config"); cli.exec(""); cli.close();
  assert.equal(refusal({store, slot:1}), "Serial0/1/0 still has settings: clock rate 64000. Remove them on the interface.");
});

test("settings never saved are named without write memory", async () => {
  const t = await router("R2911", "gigabit"), port = portOf("R2911", "gigabit");
  t.save();
  t.type(`interface ${port}`, "ip address 10.0.0.1 255.255.255.0");
  assert.equal(refusal(t), `${port} still has settings: ip address 10.0.0.1 255.255.255.0. Remove them on the interface.`);
});

test("lines outside the interface are named, both serial ports at once", async () => {
  const t = await router("R2911", "serial");
  t.save();
  t.type("ip route 0.0.0.0 0.0.0.0 Serial0/1/0", "router ospf 1", "passive-interface Serial0/1/1");
  assert.equal(refusal(t), "Serial0/1/0 still has settings: ip route 0.0.0.0 0.0.0.0 Serial0/1/0. " +
    "Serial0/1/1 still has settings: passive-interface Serial0/1/1 (under router ospf 1). Remove those lines.");
});

test("a long list shows three lines and how many more", async () => {
  const t = await router("R2911", "gigabit"), port = portOf("R2911", "gigabit");
  t.save();
  t.type(`interface ${port}`, "description Uplink", "ip address 10.0.0.1 255.255.255.0", "ip nat outside", "ip ospf cost 5", "no cdp enable");
  assert.match(refusal(t), /^GigabitEthernet0\/1\/0 still has settings: [^;.]+[^;]*; [^;]+; [^;]+; and 2 more\. Remove them on the interface\.$/);
});

test("without the lines, the refusal stays general and still names write memory where the saved settings have the port", () => {
  const spec = {nodes:[{name:"R",kind:"router",model:"R4321",clockRate:{"Serial0/1/0":64000},startupConfig:{node:{name:"R",kind:"router",model:"R4321",clockRate:{"Serial0/1/0":64000}}}}],links:[]};
  assert.throws(() => editor.fitModule(spec,"R",1,"empty"), {message:"Clear the settings for Serial0/1/0, then enter write memory, before removing its module."});
});
