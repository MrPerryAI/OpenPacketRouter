// The same project file codec runs in the browser and through the desktop bridge.
import test from "node:test";
import assert from "node:assert/strict";
import {configureDevice, deviceCli, fileToProject, getState, load, projectToFile, servicesOf, setMode, specJson} from "../../studio/src/store.js";
import {dumpYaml} from "../../engine/src/yaml.js";

const spec = {version: 1, name: "Two hosts", nodes: [
  {name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}},
  {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}
], links: [["A:eth0", "B:eth0"]]};
const project = {spec, actions: [{do: "ping", src: "A", dst: "10.0.0.2", at: 2}],
  layout: {A: {x: 10, y: 20}, B: {x: 90, y: 80}}};

test("project file round trip preserves spec, actions and layout", () => {
  const file = projectToFile(project);
  assert.deepEqual(JSON.parse(file), {format: "opr-project", version: 1, ...project});
  assert.deepEqual(fileToProject(file), project);
  const withId = projectToFile({...project, id: "class-demo"});
  assert.deepEqual(fileToProject(withId), project);
  assert.deepEqual(fileToProject(withId, {includeId: true}), {...project, id: "class-demo"});
});

test("JSON and YAML specs open with an empty script and automatic or remembered layout", () => {
  const expected = {spec, actions: [], layout: null};
  assert.deepEqual(fileToProject(JSON.stringify(spec)), expected);
  assert.deepEqual(fileToProject(dumpYaml(spec)), expected);
});

test("malformed projects fail with a reason before they can replace work", () => {
  const file = JSON.parse(projectToFile(project));
  assert.throws(() => fileToProject("{ broken"), /That file is not a project, network file or actions file/);
  assert.throws(() => fileToProject(JSON.stringify({...file, version: 9})), /Unsupported project file version/);
  assert.throws(() => fileToProject(JSON.stringify({...file, spec: {nodes: []}})), /The network file has a problem at.*links/);
  assert.throws(() => fileToProject(JSON.stringify({...file, actions: [{do: "ping", src: "Z", dst: "10.0.0.2"}]})), /The actions file has a problem at.*no node/);
  assert.throws(() => fileToProject(JSON.stringify({...file, layout: {A: {x: "10", y: 20}}})), /Invalid layout/);
  assert.throws(() => fileToProject(JSON.stringify({...file, layout: {...project.layout, C: null}})), /Invalid layout/);
});

test("Studio saves TFTP files and flash and records the transfer on its live network", () => {
  setMode("sim");
  const tftpSpec = {nodes: [
    {name: "R", kind: "router", ifaces: {eth0: "192.0.2.1/24"}},
    {name: "S", kind: "server", ifaces: {eth0: "192.0.2.2/24"}},
  ], links: [["R:eth0", "S:eth0"]]};
  assert.equal(load(tftpSpec, [], "", {keepHash: true}), true);
  assert.equal(configureDevice("S", ["service tftp", "tftp file image.bin %7B%22size%22%3A512%7D"]).error, "");
  const cli = deviceCli("R");
  try {
    cli.exec("enable");
    assert.match(cli.exec("copy tftp://192.0.2.2/image.bin flash:").output, /Copied 512 bytes/);
    assert.match(cli.exec("copy flash:image.bin tftp://192.0.2.2/renamed.bin").output, /Copied 512 bytes/);
    assert.deepEqual(servicesOf("S").tftp.files["renamed.bin"], {size: 512});
    const frames = getState().sim.steps.filter(frame => frame.kind === "tftp");
    assert.ok(frames.some(frame => /TFTP RRQ image.bin/.test(frame.desc)));
    assert.ok(frames.some(frame => /TFTP DATA 2 \(0 bytes\)/.test(frame.desc)));
    const saved = projectToFile({spec: JSON.parse(specJson()), actions: [], layout: null});
    const restored = fileToProject(saved).spec;
    assert.deepEqual(restored.nodes[0].flash["image.bin"], {size: 512});
    assert.deepEqual(restored.nodes[1].services.tftp.files["renamed.bin"], {size: 512});
  } finally { cli.close(); }
});

test("Studio pastes FTP and DNS turns, hides credentials and notices a cut cable", async () => {
  const store = await import("../../studio/src/store.js");
  const paste = text => store.pasteCommands({clipboardData: {getData: () => text}, preventDefault() {},
    currentTarget: {value: "", selectionStart: 0, selectionEnd: 0}}, () => {}, "A");
  setMode("sim");
  load({...spec, nodes: [{...spec.nodes[0], nameServer: "10.0.0.2"}, {...spec.nodes[1], kind: "server",
    services: {dns: {"files.test": "10.0.0.2"}, ftp: {users: {ann: "demo"}, files: {"a.txt": "sample"}}}}]}, [], "", {keepHash: true});
  const c = store.windowConsole("A");
  for (const cmd of ["ft", "ftp"]) {
    paste(cmd + " 10.0.0.99" + (cmd === "ftp" ? " > x" : "") + "\nprivateUser\nprivateInput\nipconfig");
    assert.doesNotMatch(c.log + c.cli.history + specJson() + JSON.stringify(getState().actions), /privateUser|privateInput|ipconfig/);
    assert.match(c.log, /rest of the paste/);
  }
  store.consoleEnter("ftp files.test", "A");
  assert.match(c.cli.prompt(), /Username/);
  store.toggleCut(0);
  // The user name at Username: is shown, as any client shows it; nothing behind it is, and it is not kept.
  paste("privateUser\nprivateInput\nipconfig");
  assert.equal(c.cli.toolActive, false);
  assert.doesNotMatch(c.log, /privateInput|ipconfig/);
  assert.doesNotMatch(c.cli.history + specJson() + JSON.stringify(getState().actions), /privateUser|privateInput|ipconfig/);
  store.toggleCut(0);
  // The same from the PC's Command Prompt, which hands ftp's lines to the console.
  const answeredThere = [];
  const prompted = text => store.pasteCommands({clipboardData: {getData: () => text}, preventDefault() {},
    currentTarget: {value: "", selectionStart: 0, selectionEnd: 0}}, () => {}, "A", line => store.consoleClient("A", line) ?? (answeredThere.push(line), null));
  for (const first of ["ftp 10.0.0.99", "ft 10.0.0.99", "do ftp 10.0.0.99", "ftp 10.0.0.99 > x", "ftp ann@10.0.0.2"]) {
    const before = c.log.length;
    prompted(first + "\npromptUser\npromptInput\nipconfig");
    assert.match(c.log.slice(before), /rest of the paste/, first);
    assert.deepEqual(answeredThere, [], first);
    assert.doesNotMatch(c.log + c.cli.history + specJson() + JSON.stringify(getState().actions), /promptUser|promptInput/, first);
  }
  prompted("ipconfig\nftp files.test\nann\ndemo\nquit");
  assert.deepEqual(answeredThere, ["ipconfig"]);
  assert.match(c.log, /230 Signed in/);
  const private_ = () => c.log + c.cli.history + specJson() + JSON.stringify(getState().actions);
  // One letter is enough for the parser, in the console too.
  paste("f 10.0.0.99\nshortUser\nshortInput");
  assert.doesNotMatch(private_(), /shortUser|shortInput/);
  // A prompt left open is what the Command Prompt shows; ftp typed there opens nothing, so what was pasted behind it is not looked up.
  store.takePromptLog("A");
  assert.equal(store.atClientPrompt("A"), false);
  store.consoleEnter("nslookup", "A");
  assert.equal(store.atClientPrompt("A"), true);
  paste("ftp files.test\nhiddenUser\nhiddenInput");
  assert.doesNotMatch(private_(), /hiddenUser|hiddenInput/);
  store.consoleEnter("quit", "A");
  assert.equal(store.atClientPrompt("A"), false);
  // The Command Prompt is the ordinary prompt, wherever the CLI tab was left, and keeps what was said for it.
  for (const line of ["enable", "configure terminal"]) store.consoleEnter(line, "A");
  prompted("ftp files.test\nann\ndemo\nquit");
  assert.equal(c.cli.mode, "user");
  const said = store.takePromptLog("A");
  assert.match(said, /^A>ftp files\.test\n220[\s\S]*230 Signed in[\s\S]*221/);
  assert.equal(store.takePromptLog("A"), "");
  // A question left open in the CLI tab does not take the first line, so the lines behind it reach ftp.
  for (const line of ["enable", "reload"]) store.consoleEnter(line, "A");
  assert.match(c.cli.prompt(), /reload|Save/);
  prompted("ftp files.test\nquestionUser\nquestionInput\nipconfig");
  assert.equal(c.cli.prompt(), "Username: ");
  assert.doesNotMatch(c.cli.history + specJson() + JSON.stringify(getState().actions), /questionUser|questionInput/);
  store.consoleAbort("A");
  // Leaving an interrupted sign-in needs no line.
  paste("ftp files.test\nann");
  store.switchPower("A"); store.switchPower("A");
  assert.equal(store.atClientPrompt("A"), true);
  assert.equal(store.consoleAbort("A"), true);
  assert.equal(store.atClientPrompt("A"), false);
  paste("ftp files.test\nann");
  store.switchPower("A"); store.switchPower("A");
  c.cli.prompt();
  assert.ok(c.cli.hiddenInput && c.cli.authenticating, "help and completion stay disabled for the interrupted entry");
  store.consoleEnter("restartInput", "A");
  assert.doesNotMatch(c.log + c.cli.history + JSON.stringify(getState().actions), /restartInput/);
  // A wrong password stops the paste, so what follows it is neither shown as a user name nor run.
  paste("nslookup\nfiles.test\nexit\nftp files.test\nann\nwrongPass\nafterWrong\nipconfig");
  assert.equal(c.cli.prompt(), "Username: ");
  assert.doesNotMatch(c.log + c.cli.history + JSON.stringify(getState().actions), /afterWrong/);
  paste("ann\ndemo\nget a.txt");
  assert.match(c.log, /sample/);
  assert.doesNotMatch(c.log + c.cli.history.join(" "), /wrongPass|demo/);
  assert.doesNotMatch(specJson() + JSON.stringify(getState().actions), /wrongPass/);
  assert.equal(store.pcFilesOf("A")["a.txt"], "sample");
  assert.equal(JSON.parse(specJson()).nodes[0].pcFiles, undefined);
  store.savePcFile("A", "a.txt", store.pcFilesOf("A")["a.txt"]);
  const {inflateRawSync} = await import("node:zlib");
  const link = inflateRawSync(Buffer.from((await store.shareHash()).split("=")[1], "base64url")).toString();
  assert.doesNotMatch(link, /wrongPass|privateInput|privateUser|promptInput|promptUser|restartInput/);
  assert.equal(JSON.parse(link).spec.nodes[0].pcFiles["a.txt"], "sample");
  assert.ok(getState().sim.steps.some(frame => /21\b/.test(frame.desc)));
  assert.match(JSON.stringify(getState().sim.steps), /PASS demo/, "a capture shows that FTP sends the password as readable text");
  store.toggleCut(0);
  store.consoleEnter("dir", "A");
  assert.equal(c.cli.prompt(), "A>");
  paste("ftp 10.0.0.2\nann\nneverEcho");
  assert.doesNotMatch(c.log, /neverEcho/);
  store.toggleCut(0);
  paste("ftp 10.0.0.2\nann\ndemo");
  assert.equal(c.cli.prompt().trim(), "ftp>");
  store.switchPower("B");
  store.consoleEnter("ls", "A");
  assert.equal(c.cli.prompt(), "A>");
});

test("telnet typed at the Command Prompt starts from the PC, also when its console is still signed in to a router", async () => {
  const store = await import("../../studio/src/store.js");
  load({version: 1, nodes: [{name: "PC", kind: "host", ifaces: {eth0: "10.0.0.1/24"}},
    {name: "R", kind: "router", ifaces: {eth0: "10.0.0.2/24"}}], links: [["PC:eth0", "R:eth0"]]}, [], "", {keepHash: true});
  assert.equal(configureDevice("R", ["line vty 0 4", "password cisco", "login", "transport input telnet"]).error, "");
  store.consoleRemote("PC", "telnet 10.0.0.2");
  store.consoleEnter("cisco", "PC");
  const c = getState().sessions.get("PC");
  assert.equal(c.cli.device, "R");
  const from = c.log.length;
  store.consoleRemote("PC", "telnet 10.0.0.2");
  assert.match(c.log.slice(from), /^Returned from R\.\nPC>telnet 10\.0\.0\.2/);
  assert.equal(c.cli.prompt(), "Password: ");
  store.consoleAbort("PC");
});

test("the FTP window explains a blocked data connection", async () => {
  const store = await import("../../studio/src/store.js");
  setMode("sim");
  load({version: 1, nodes: [
    {name: "PC", kind: "host", ifaces: {eth0: "10.0.0.2/24"}, gw: "10.0.0.1"},
    {name: "R", kind: "router", ifaces: {eth0: "10.0.0.1/24", eth1: "10.0.1.1/24"},
      acl: {lists: {CTRL: [{action: "permit", proto: "tcp", dport: 21}, {action: "deny"}]}, bind: {eth0: {in: "CTRL"}}}},
    {name: "S", kind: "server", ifaces: {eth0: "10.0.1.2/24"}, gw: "10.0.1.1", services: {ftp: {users: {ann: "demo"}}}},
  ], links: [["PC:eth0", "R:eth0"], ["R:eth1", "S:eth0"]]}, [], "", {keepHash: true});
  const r = store.runApplication("PC", {do: "ftp", dst: "10.0.1.2", user: "ann", password: "demo", mode: "passive", operation: "ls"});
  assert.equal(r.error, "The FTP data connection failed: a firewall or an access list on the way may be blocking it.");
});

const login = async () => {
  const store = await import("../../studio/src/store.js");
  setMode("sim");
  load({version: 1, nodes: [{name: "PC", kind: "host", ifaces: {eth0: "10.0.0.1/24"}},
    {name: "R", kind: "router", ifaces: {eth0: "10.0.0.2/24"}}], links: [["PC:eth0", "R:eth0"]]}, [], "", {keepHash: true});
  assert.equal(configureDevice("R", ["line vty 0 4", "password cisco", "login", "transport input telnet"]).error, "");
  store.windowConsole("PC");
  return {store, shown: () => store.promptLog("PC")};
};

test("the Command Prompt keeps the first replies of nslookup and ftp, and no line typed elsewhere", async () => {
  const {store, shown} = await login();
  store.consoleEnter("ipconfig", "PC");
  store.consoleClient("PC", "nslookup");
  assert.match(shown(), /PC>nslookup\n/);
  store.promptEnter("exit", "PC");
  store.consoleEnter("show ip route", "PC");
  assert.doesNotMatch(shown(), /ipconfig|show ip route/);
  assert.match(store.takePromptLog("PC"), /nslookup[\s\S]*exit/);
  store.consoleClient("PC", "ftp 10.0.0.2");
  assert.match(shown(), /ftp 10\.0\.0\.2\n% No FTP service/);
});

test("replies that arrive after the line was typed stay with the window that typed it", async () => {
  const {store, shown} = await login();
  store.consoleRemote("PC", "telnet 10.0.0.2");
  store.promptEnter("cisco", "PC");
  store.takePromptLog("PC");   // the window showed the sign-in; what follows is the ping
  store.consoleRemote("PC", "telnet 10.0.0.2");
  store.promptEnter("cisco", "PC");
  store.promptEnter("ping 10.0.0.1", "PC");
  store.fastForward(20);
  assert.match(shown(), /5 sent, 5 answered/);
  const before = shown();
  store.consoleEnter("ping 10.0.0.1", "PC");   // the Console tab's ping
  store.fastForward(20);
  assert.equal(shown(), before);
});

test("an ftp prompt opened in the Console does not take over the Command Prompt", async () => {
  const {store} = await login();
  store.consoleEnter("nslookup", "PC");
  assert.equal(store.promptHeld("PC"), false);
  store.consoleEnter("exit", "PC");
  store.consoleClient("PC", "nslookup");
  assert.equal(store.promptHeld("PC"), true);
  store.consoleEnter("server 10.0.0.2", "PC");   // the same session, continued in the Console
  assert.equal(store.promptHeld("PC"), true);
  store.consoleEnter("exit", "PC");
  store.consoleEnter("nslookup", "PC");
  assert.equal(store.promptHeld("PC"), false);
});
