import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const spec = () => ({version:1,nodes:[{name:"R1",kind:"router",ifaces:{e0:"10.0.0.1/24"}},{name:"R2",kind:"router",ifaces:{e0:"10.0.0.2/24"}}],links:[["R1:e0","R2:e0"]]});
function device(...lines) {
  const b = engineBackend(spec()), s = createSession(b,"R1",{mode:"config"});
  for (const line of lines) assert.equal(s.exec(line).output,"",line);
  return b;
}
const run = (b,name,line) => createSession(b,name,{mode:"priv"}).exec(line).output;
const now = b => b.network().time;

for (const protocol of ["telnet","ssh"]) test(protocol + ": after a wrong password the next try waits and then works", () => {
  const b = device("username lab secret pw","ip domain-name lab.example","crypto key generate rsa",
    "line vty 0 4","login local","transport input all","exit","login delay 10","login block-for 60 attempts 3 within 60","login on-failure log");
  const pc = createSession(b,"R2",{mode:"priv"});
  const open = () => { pc.exec(protocol === "ssh" ? "ssh -l lab 10.0.0.1" : "telnet 10.0.0.1"); if (protocol === "telnet") pc.exec("lab"); };
  open();
  pc.exec("wrong");
  const failed = now(b);
  if (protocol === "telnet") pc.exec("lab");
  assert.match(pc.exec("pw").output,/Connected to R1/);
  assert.ok(now(b) - failed >= 9, "the clock moved on by the delay: " + (now(b) - failed));
  assert.equal(b.loginState("R1").failures,1);
  assert.equal((run(b,"R1","show logging").match(/Remote sign-in failed/g) || []).length,1);
});

test("a new connection inside the delay is not refused", () => {
  const b = device("line vty 0 4","password pw","login","transport input all","exit","login delay 10");
  const one = createSession(b,"R2",{mode:"priv"});
  one.exec("telnet 10.0.0.1"); one.exec("wrong");
  const two = createSession(b,"R2",{mode:"priv"});
  assert.doesNotMatch(two.exec("telnet 10.0.0.1").output,/failed|refused/);
  assert.match(two.exec("pw").output,/Connected to R1/);
});

for (const [kind, lines, user] of [
  ["local account", ["username lab secret pw","line console 0","login local"], "lab"],
  ["line password", ["line console 0","password pw","login"], null],
  ["aaa", ["username lab secret pw","aaa new-model","aaa authentication login default local"], "lab"],
]) test("console, " + kind + ": the try after a wrong password waits", () => {
  const b = device(...lines,...(kind === "aaa" ? [] : ["exit"]),"login delay 8");
  const s = createSession(b,"R1");
  if (user) s.exec(user);
  s.exec("wrong");
  const failed = now(b);
  if (user) s.exec(user);
  assert.doesNotMatch(s.exec("pw").output,/did not match|stopped/);
  assert.equal(s.prompt(),"R1>");
  assert.ok(now(b) - failed >= 8, "waited " + (now(b) - failed));
});

test("without login delay a wrong console password moves no time", () => {
  const b = device("line console 0","password pw","login");
  const s = createSession(b,"R1");
  const before = now(b);
  s.exec("wrong"); s.exec("pw");
  assert.equal(now(b),before);
});

const bundle = count => {
  const ports = Array.from({length:count},(_,i) => "p" + (i + 1));
  return engineBackend({nodes:["D","E"].map(name => ({name,kind:"switch",channels:{Po1:{ports}}})),links:ports.map(p => ["D:" + p,"E:" + p])});
};

test("a port-channel carries eight members; the rest stand by as H and take over", () => {
  const b = bundle(10);
  b.advance(10);
  const summary = run(b,"D","show etherchannel summary");
  assert.match(summary,/p8\(P\) p9\(H\) p10\(H\)/);
  assert.match(summary,/H hot standby/);
  assert.match(run(b,"D","show etherchannel port-channel"),/p9\s+active\s+hot standby/);
  run(b,"D","conf t");
  const s = createSession(b,"D",{mode:"config"});
  s.exec("interface p2"); s.exec("shutdown");
  b.advance(10);
  assert.match(run(b,"D","show etherchannel summary"),/p2\(D\).*p9\(P\) p10\(H\)/);
});

test("eight members have no standby line in the legend", () => {
  const b = bundle(8);
  b.advance(10);
  assert.doesNotMatch(run(b,"D","show etherchannel summary"),/hot standby|\(H\)/);
});

test("storm control and port priority on a port-channel say to use the member ports", () => {
  const b = bundle(2), s = createSession(b,"D",{mode:"config"});
  s.exec("interface port-channel 1");
  for (const line of ["storm-control broadcast level 5","storm-control broadcast level pps 9","storm-control broadcast rate 100kbit burst 1600",
    "storm-control action shutdown","storm-control action trap","lacp port-priority 5"])
    assert.match(s.exec(line).output,/member ports/,line);
});

test("no forms take the value that was set, and the pps form says the lower limit is not simulated", () => {
  const b = engineBackend({nodes:[{name:"D",kind:"switch",model:"S2960"}],links:[]}), s = createSession(b,"D",{mode:"config"});
  const ok = (...lines) => { for (const line of lines) assert.equal(s.exec(line).output,"",line); };
  ok("login delay 3","lacp system-priority 10","interface fa0/1","lacp port-priority 9","storm-control broadcast level 20");
  ok("no storm-control broadcast level 20","storm-control broadcast level pps 100");
  assert.match(s.exec("storm-control broadcast level pps 100 50").output,/lower threshold is not simulated/);
  ok("no storm-control broadcast level pps 100","no lacp port-priority 9","exit","no lacp system-priority 10","no login delay 3");
  assert.doesNotMatch(run(b,"D","show run"),/storm-control|lacp|login/);
});
