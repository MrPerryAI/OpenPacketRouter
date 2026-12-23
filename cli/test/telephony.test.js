// The call manager's commands, option 150, and the phone's own commands.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {runPracticeChecks, checkProblem} from "../src/checks.js";

const spec = () => ({version: 1, nodes: [
  {name: "SW1", kind: "switch", model: "S24", vlanDb: {"20": {}}, vlans: {"FastEthernet0/1": {access: 1, voice: 20}, "FastEthernet0/2": {access: 1, voice: 20}, "FastEthernet0/24": {access: 20}}},
  {name: "R1", kind: "router", ifaces: {eth0: "10.0.20.1/24"}},
  {name: "PH1", kind: "host", model: "IP-PHONE"},
  {name: "PH2", kind: "host", model: "IP-PHONE"},
], links: [["PH1:FastEthernet0", "SW1:FastEthernet0/1"], ["PH2:FastEthernet0", "SW1:FastEthernet0/2"], ["R1:eth0", "SW1:FastEthernet0/24"]]});
const session = (b, d, mode = "config") => createSession(b, d, {mode});
const ok = (s, line) => { const r = s.exec(line); assert.ok(!/(^|\n)%/.test(r.output), `${line}: ${r.output}`); return r.output; };
const no = (s, line, why) => assert.match(s.exec(line).output, why, line);
const dotted = mac => mac.replace(/:/g, "").match(/.{4}/g).join(".");

function built() {
  const b = engineBackend(spec());
  const macs = ["PH1", "PH2"].map(n => dotted(b.network().node(n).ifaces.FastEthernet0.mac));
  const r = session(b, "R1");
  for (const line of ["ip dhcp pool VOICE", "range 10.0.20.100 10.0.20.110", "default-router 10.0.20.1", "option 150 ip 10.0.20.1", "exit",
    "telephony-service", "max-ephones 4", "max-dn 4", "ip source-address 10.0.20.1 port 2000",
    "ephone-dn 1", "number 1001", "ephone-dn 2", "number 1002",
    "ephone 1", `mac-address ${macs[0]}`, "button 1:1", "ephone 2", `mac-address ${macs[1]}`, "button 1:2", "end"]) ok(r, line);
  b.advance(30);
  return {b, r, macs};
}

test("configure the call manager; show ephone lists the registered phones", () => {
  const {r, macs} = built();
  const out = ok(r, "show ephone");
  assert.ok(out.includes(macs[0]) && out.includes("1001") && /registered/i.test(out), out);
  assert.match(ok(r, "show ephone registered"), /1002/);
  const config = ok(r, "show running-config");
  for (const line of ["telephony-service", " max-ephones 4", " max-dn 4", " ip source-address 10.0.20.1 port 2000", "ephone-dn 1", " number 1001", "ephone 1", ` mac-address ${macs[0]}`, " button 1:1", " option 150 ip 10.0.20.1"])
    assert.ok(config.includes(line), `${line}\n${config}`);
});

test("phone commands: call, answer, hangup, and show phone reports the call", () => {
  const {b} = built();
  const a = session(b, "PH1", "user"), c = session(b, "PH2", "user");
  assert.match(ok(a, "show phone"), /Registered as 1001/);
  assert.match(ok(a, "call 1002"), /1002/);
  assert.match(ok(c, "show phone"), /Ringing.*1001/);
  ok(c, "answer"); b.advance(3); ok(a, "hangup"); b.advance(2);
  assert.match(ok(c, "show phone"), /loss 0 %/);
  no(c, "answer", /No call is ringing/);
});

test("refusals are in plain words", () => {
  const {r} = built();
  ok(r, "configure terminal");
  no(r, "ephone-dn 9", /max-dn/);
  no(r, "ephone 9", /max-ephones/);
  ok(r, "telephony-service");
  no(r, "ip source-address 10.0.20.1 port 2001", /2000/);
  no(r, "max-dn 1", /ephone-dn 2/);
  ok(r, "ephone 1");
  no(r, "button 2:1", /one line/);
  no(r, "button 1:2", /shared/i);
  ok(r, "ephone-dn 3");
  no(r, "number 1001", /already/);
});

test("no forms remove what was set", () => {
  const {b, r} = built();
  ok(r, "configure terminal");
  for (const line of ["telephony-service", "no auto-reg-ephone", "auto-reg-ephone", "no ip source-address", "ephone 1", "no button 1:1", "no mac-address", "ephone-dn 1", "no number", "no ephone 1", "no ephone-dn 1", "no telephony-service"]) ok(r, line);
  assert.equal(b.spec().nodes.find(n => n.name === "R1").telephony, undefined);
});

test("a practice check tries a call on a copy of the network", () => {
  const {b} = built();
  const check = {type: "call", text: "PH1 can call PH2", from: "PH1", to: "PH2"};
  const run = change => {
    const s = JSON.parse(JSON.stringify(b.spec()));
    change?.(s);
    return runPracticeChecks({...s, checks: [check]})[0];
  };
  assert.deepEqual([run().status, run().seen], ["done", ""]);
  const r1 = s => s.nodes.find(n => n.name === "R1");
  assert.match(run(s => { delete r1(s).services.dhcp.option150; }).seen, /PH1 is not registered/);
  assert.match(run(s => { delete r1(s).telephony.phones["2"].buttons; }).seen, /PH2 has no line number/);
  const blocked = run(s => { r1(s).acl = {lists: {V: [{action: "deny", proto: "udp", dport: "16384-32767"}, {action: "permit"}]}, bind: {eth0: {in: "V"}}}; });
  assert.equal(blocked.status, "done", "voice goes straight between phones, not through the router");
  assert.match(checkProblem({...check, to: "R1"}, b.spec()), /R1 is not an IP phone/);
});

test("the CLI keeps each phone's address in the spec it saves", () => {
  const b = engineBackend(spec());
  const stored = b.spec().nodes.filter(n => n.model === "IP-PHONE").map(n => n.mac);
  assert.deepEqual(stored, ["PH1", "PH2"].map(n => b.network().node(n).ifaces.FastEthernet0.mac));
  assert.deepEqual(b.exportSpec().nodes.filter(n => n.model === "IP-PHONE").map(n => n.mac), stored);
});
