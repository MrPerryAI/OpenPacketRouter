#!/usr/bin/env node
// opr-cli: a console on one device of an OpenPacketRouter spec.
//
//   opr-cli SPEC DEVICE                         interactive (? for help, Tab to complete, Ctrl-Z / end to leave config)
//   opr-cli SPEC DEVICE -c "enable" -c "show ip route | json"     run commands, print each with its output
//   printf 'enable\nconf t\nhostname CORE\nend\nwrite\n' | opr-cli SPEC DEVICE                   commands from stdin
//   opr-cli SPEC DEVICE --json -c ...           one JSON array: [{command, output, json?}], for scripts
//   (interactive: the network runs in real time while you type, and the device's event and debug messages appear on the screen;
//    --speed N runs it N times faster, --no-clock keeps it still between commands, as in -c runs)
//   opr-cli FILE --check [--json] [--hints]     run the practice checks of a network or project file (exit 0: all done, 1: not yet)
//   opr-cli SPEC DEVICE --render linux|frr|openwrt   what the device's configuration looks like on that system
//                                               (--lab-parity with linux: also the settings that make the kernel's
//                                               frames match the engine's, as the validators use)
//
//   opr-cli SPEC DEVICE --pcap FILE             also write every frame the session put on a cable to FILE, for Wireshark
//                                               (--pcap-at DEVICE:PORT: only the cable on that port)
// After an `ftp HOST` that opens no prompt or a wrong FTP password, up to two following lines (the user name and password; blank lines are
// not counted) are skipped, from stdin or -c. After a `telnet` or `ssh` that does not connect, only lines that are no command are skipped.
// `write` saves the changed spec back to SPEC. Exit code: 0 ok, 1 a command was refused, 2 usage or file error.
import fs from "node:fs";
import readline from "node:readline";
import {setTimeout as wait} from "node:timers/promises";
import {createSession} from "../src/index.js";
import {paged} from "../src/pager.js";
import {startLive} from "../src/liveconsole.js";
import {yaml, spec as specMod} from "../src/engine-modules.js";
import {captureSession} from "../src/capture.js";
const {parseData, dumpYaml} = yaml;
import {engineBackend} from "../src/backends/engine.js";
import {linuxCommands} from "../src/backends/linux.js";
import {frrConfig} from "../src/backends/frr.js";
import {uciCommands, uciNotRendered, cableNotRendered, linuxNotRendered} from "../src/backends/openwrt.js";

const USAGE = "usage: opr-cli SPEC DEVICE [-c COMMAND]... [--json] [--render linux|frr|openwrt [--lab-parity]] [--speed N] [--no-clock] [--pcap FILE [--pcap-at DEVICE:PORT]]\n       opr-cli FILE --check [--json] [--hints]";
const argv = process.argv.slice(2), cmds = [], pos = [];
let pcap = null, pcapAt = null, check = false, hints = false, json = false, render = null, labParity = false, speed = 1, clock = true;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "-c") cmds.push(argv[++i] ?? "");
  else if (a === "--json") json = true;
  else if (a === "--pcap") pcap = argv[++i];
  else if (a === "--pcap-at") pcapAt = argv[++i];
  else if (a === "--check") check = true;
  else if (a === "--hints") hints = true;
  else if (a === "--render") render = argv[++i];
  else if (a === "--lab-parity") labParity = true;
  else if (a === "--speed") { speed = Number(argv[++i]); if (!(speed > 0)) { console.error("opr-cli: --speed needs a number above 0 (1 is real time)"); process.exit(2); } }
  else if (a === "--no-clock") clock = false;
  else if (a === "-h" || a === "--help") { console.log(USAGE); process.exit(0); }
  else pos.push(a);
}
if (check) {
  if (pos.length !== 1) { console.error(USAGE); process.exit(2); }
  const {checkFile} = await import("../src/checkfile.js");
  process.exit(checkFile(pos[0], {json, hints}));
}
if (pos.length !== 2) { console.error(USAGE); process.exit(2); }
const [file, device] = pos;
let spec;
try { spec = parseData(fs.readFileSync(file, "utf8"), file); } catch (e) { console.error(`opr-cli: Could not read network file "${file}". ${e.message}`); process.exit(2); }
for (const w of specMod.validateSpec(spec).warnings) if (w.plain) console.error(`Warning: ${w.message}`);
const backend = engineBackend(spec, {save: s => { fs.writeFileSync(file, /\.ya?ml$/i.test(file) ? dumpYaml(s) : JSON.stringify(s, null, 1) + "\n"); return true; }});
if (!backend.kind(device)) { console.error(`opr-cli: No device named ${device} in ${file}. Available devices: ${backend.devices().join(", ")}`); process.exit(2); }

if (backend.kind(device) === "hub") { console.error(`opr-cli: ${device} is a hub: it has no console and nothing to configure.`); process.exit(2); }

if (render) {
  const model = backend.getConfig(device), opts = {kind: backend.kind(device), ports: backend.ports(device), labParity};
  const out = {linux: () => linuxCommands(model, opts).join("\n"), frr: () => frrConfig(model, opts), openwrt: () => uciCommands(model, opts).join("\n")}[render];
  if (!out) { console.error(`opr-cli: Choose linux, frr, or openwrt for --render.`); process.exit(2); }
  let text;
  try { text = out(); } catch (e) { console.error(`opr-cli: ${e.message}`); process.exit(2); }
  console.log(text);
  if (render !== "openwrt") for (const n of (render === "linux" ? linuxNotRendered : cableNotRendered)(model, opts)) console.error(`opr-cli: --render ${render}: not rendered: ${n.what}${n.via ? ` (${n.via})` : ""}`);
  if (render === "openwrt") for (const n of uciNotRendered(model, opts)) console.error(`opr-cli: --render openwrt: not rendered: ${n.what}${n.via ? ` (${n.via})` : ""}`);
  await new Promise(done => process.stdout.write("", done));   // a pipe takes a long rendering a piece at a time: exiting now would cut it off
  process.exit(0);
}

// Only a person at a terminal gets paging (terminal length defaults to 24 there); scripts and -c runs are never paged.
const session = createSession(backend, device, {console: true, interactive: !cmds.length && !!process.stdin.isTTY});

const capture = pcap ? captureSession(backend, pcapAt) : null;
if (capture) process.on("exit", () => {
  const made = capture.file(), {bytes, written} = made, left = capture.leftOut(made);
  try { fs.writeFileSync(pcap, bytes); console.error(`Capture: ${written} frames written to ${pcap}${left ? `\n${left}` : ""}`); }
  catch (e) { console.error(`opr-cli: Could not write the capture "${pcap}". ${e.message}`); process.exitCode = 2; }
});

const pasteNotice = "The rest of the paste was not run.";
async function batch(lines) {
  const results = [];
  let refused = false;
  if (session.greeting) {
    if (json) results.push({command: null, prompt: "", output: session.greeting});
    else console.log(session.greeting);
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const prompt = session.prompt(), command = session.hiddenInput ? null : line;
    const r = session.exec(line);
    capture?.attach();
    if (r.delayMs) await wait(r.delayMs);
    if (/^%|\n%/.test(r.output)) refused = true;
    if (json) results.push({command, prompt, output: r.output, ...(r.json !== undefined ? {json: r.json} : {})});
    else console.log(`${prompt}${command ?? ""}${r.output ? "\n" + r.output : ""}`);
    if (session.closed) break;
    // A pipe (and a list of -c commands) has no paste boundaries: the lines that may hold the user name and password are skipped, then it goes on.
    if (r.signInFailed !== undefined && session.ftpLogin) session.abort();   // a wrong password: what follows in a script is not typed at Username:
    if (r.signInFailed && i + 1 < lines.length) {
      // Behind a telnet or ssh that did not connect, only what is no command here can be a user name or password.
      let skipped = 0;
      for (let left = r.signInFailed; left && i + 1 < lines.length; i++) {
        const next = lines[i + 1];
        if (!next.trim()) continue;
        if (r.notConnected && session.recognizes(next)) break;
        skipped++; left--;
      }
      const notice = r.notConnected ? "The sign-in lines after it were not run." : pasteNotice;
      if (skipped || !r.notConnected) {
        if (json) results.push({command: null, prompt: "", output: notice});
        else console.log(notice);
      }
    }
  }
  if (session.authenticating && (!session.toolActive || session.ftpLogin) && !session.closed) {
    refused = true;
    if (json) results.push({command: null, prompt: session.prompt(), output: ""});
    else console.log(session.prompt());
  }
  if (json) console.log(JSON.stringify(results, null, 2));
  process.exitCode = refused ? 1 : 0;
}

if (cmds.length) await batch(cmds);
else if (!process.stdin.isTTY) {
  let buf = ""; process.stdin.setEncoding("utf8");
  process.stdin.on("data", d => { buf += d; });
  process.stdin.on("end", () => batch(buf.replace(/\r?\n$/, "").split(/\r?\n/)));
} else {
  console.log(`${device}: OpenPacketRouter CLI. Type ? for help, Tab to complete, exit to leave.\n`);
  if (session.greeting) console.log(session.greeting);
  const rl = readline.createInterface({input: process.stdin, output: process.stdout, historySize: 256, prompt: session.prompt(),
    completer: line => { const word = line.match(/\S*$/)[0]; return [word ? session.complete(line).options : [], word]; }});
  const tty = rl._ttyWrite.bind(rl), write = rl._writeToOutput.bind(rl);
  let muted = false, idleTimer, waiting = false, moreKey = null, leaveConfig = false;
  const more = () => new Promise(resolve => { moreKey = resolve; });
  // the keyboard recall list follows `terminal history size` (the interface is created with the largest size, 256)
  const syncHistorySize = () => { if (rl.history.length > session.terminal.historySize) rl.history.length = session.terminal.historySize; };
  rl.on("history", history => { if (session.authenticating) history.shift(); });
  rl._writeToOutput = text => { if (!muted) write(text); };
  // Bracketed pastes may span reads. On older terminals one read is the
  // only available boundary. Filter before readline echoes or saves any key.
  let bracketed = false, discard = false, notified = false;
  if (process.stdout.isTTY) process.stdout.write("\x1b[?2004h");
  process.stdin.prependListener("data", () => { if (!bracketed) discard = false; });
  rl._ttyWrite = (text, key) => {
    if (key?.name === "paste-start") { bracketed = true; return; }
    if (key?.name === "paste-end") { bracketed = discard = false; return; }
    if (discard) {
      if (key?.name === "enter") return;   // the line feed behind a carriage return is not another line
      if (!notified) { process.stdout.write(pasteNotice + "\n"); notified = true; }
      return;
    }
    if (moreKey) {   // at a --More-- prompt: space = next screen, enter = next line, q / Ctrl-C = stop
      const answer = key?.name === "return" || key?.name === "enter" ? "line" : text === " " ? "page" : text === "q" || key?.name === "escape" || (key?.ctrl && key.name === "c") ? "quit" : null;
      if (answer) { const done = moreKey; moreKey = null; done(answer); }
      return;
    }
    if (waiting) return;
    // A ping or traceroute holds the console, as on a real router: typed keys are not taken, and Ctrl-Shift-6 (Ctrl-^, byte 0x1E) stops it. Ctrl-C and Ctrl-D still reach readline, so nobody is ever stuck.
    if (session.busy) {
      if (text === "\x1e" || key?.sequence === "\x1e" || (key?.ctrl && key.name === "^")) session.abort();
      else if (key?.ctrl && (key.name === "c" || key.name === "d")) tty(text, key);
      return;
    }
    if (session.toolActive && key?.ctrl && key.name === "c") {
      rl.line = ""; rl.cursor = 0;
      session.abort(); process.stdout.write("\n"); showPrompt(); return;
    }
    if (session.authenticating) {
      if (key && (["up", "down", "tab"].includes(key.name) || (key.ctrl && ["p", "n", "r"].includes(key.name)))) return;
      tty(text, key); return;
    }
    if (text === "?") { process.stdout.write("?\n" + session.help(rl.line + "?") + "\n"); rl.prompt(true); return; }
    // Ctrl-Z: a complete pending command runs first, then configuration mode is left (an empty line just leaves it).
    if (key?.ctrl && key.name === "z") { leaveConfig = true; rl.write(null, {name: "return", sequence: "\r"}); return; }
    tty(text, key);
  };
  function showPrompt() {
    clearTimeout(idleTimer);
    muted = false;
    rl.setPrompt(session.prompt()); rl.prompt();
    muted = session.hiddenInput;
    if (Number.isFinite(session.idleRemaining)) idleTimer = setTimeout(() => {
      const synchronous = session.loggingSynchronous, notice = session.expire();
      if (notice) console.log(`${synchronous ? "\n" : ""}${notice}`);
      if (session.closed) rl.close(); else showPrompt();
    }, Math.min(0x7fffffff, Math.max(0, session.idleRemaining)));
  }
  showPrompt();
  const live = clock ? startLive({backend, session, rl, out: process.stdout, speed}) : null;
  let inExec = false;
  rl.on("line", async line => {
    clearTimeout(idleTimer);
    if (muted) process.stdout.write("\n");
    live?.executing(true);
    let r;
    inExec = true;
    try { r = session.exec(line); } finally { live?.executing(false); inExec = false; }
    if (r.signInFailed !== undefined) { discard = true; notified = false; }
    // A paste can deliver the next key before the pager promise resolves.
    muted = session.hiddenInput;
    if (r.delayMs) { waiting = true; await wait(r.delayMs); waiting = false; }
    if (r.output) await paged(r.output, session.terminal, text => process.stdout.write(text), more);
    syncHistorySize();
    if (leaveConfig) { leaveConfig = false; session.endConfig(); }
    if (session.closed) { rl.close(); return; }
    if (session.busy) return;   // a streamed ping or traceroute: the prompt comes back when it ends or is aborted (below)
    showPrompt();
  });
  session.onIdle(() => { if (!inExec && !session.closed) { syncHistorySize(); showPrompt(); } });
  rl.on("close", () => { if (process.stdout.isTTY) process.stdout.write("\x1b[?2004l"); clearTimeout(idleTimer); live?.stop(); session.close(); });
}
