// Secure-address aging: `switchport port-security aging time|type|static`.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const net = () => engineBackend({nodes: [{name: "S", kind: "switch"}, {name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}],
  links: [["A:eth0", "S:p1"], ["B:eth0", "S:p2"]]});
const make = (...lines) => {
  const b = net(), sw = createSession(b, "S", {mode: "config"});
  for (const l of ["interface p1", "switchport port-security", "switchport port-security maximum 3", ...lines]) assert.equal(sw.exec(l).output, "", l);
  const a = createSession(b, "A", {mode: "priv"}), priv = createSession(b, "S", {mode: "priv"});
  const secured = () => priv.exec("show port-security interface p1 | json").json.secured;
  return {b, sw, priv, secured, talk: () => a.exec("ping 10.0.0.2")};
};

test("absolute aging removes a learned address after the time, traffic or not", () => {
  const t = make("switchport port-security aging time 2");
  t.talk();
  assert.equal(t.secured().length, 1);
  assert.match(t.priv.exec("show port-security interface p1").output, /Aging time: 2 minutes[\s\S]*Aging type: absolute[\s\S]*left/);
  assert.match(t.priv.exec("show port-security address").output, /Age left/);
  t.b.advance(80); t.talk(); t.b.advance(60);
  assert.equal(t.secured().length, 0);
});

test("inactivity aging counts from the last frame", () => {
  const t = make("switchport port-security aging time 2", "switchport port-security aging type inactivity");
  t.talk(); t.b.advance(80); t.talk(); t.b.advance(60);
  assert.equal(t.secured().length, 1);
  t.b.advance(120);
  assert.equal(t.secured().length, 0);
});

test("typed addresses age only with aging static, sticky ones never", () => {
  const typed = "switchport port-security mac-address 02:00:00:00:00:99";
  const keep = make(typed, "switchport port-security aging time 1");
  keep.b.advance(200);
  assert.deepEqual(keep.secured(), ["02:00:00:00:00:99"]);
  const age = make(typed, "switchport port-security aging time 1", "switchport port-security aging static");
  age.b.advance(200);
  assert.deepEqual(age.secured(), []);
  const sticky = make("switchport port-security mac-address sticky", "switchport port-security aging time 1");
  sticky.talk(); sticky.b.advance(200);
  assert.equal(sticky.secured().length, 1);
});

test("aging is in the running configuration, survives saving and pasting back, and can be removed", () => {
  const lines = ["switchport port-security aging time 5", "switchport port-security aging type inactivity", "switchport port-security aging static"];
  const t = make(...lines), text = t.priv.exec("show running-config").output;
  for (const l of lines) assert.ok(text.includes(` ${l}\n`), l);
  const saved = engineBackend(JSON.parse(JSON.stringify(t.b.spec())));
  assert.equal(createSession(saved, "S", {mode: "priv"}).exec("show running-config").output, text);
  const again = net(), p = createSession(again, "S", {mode: "config"});
  for (const l of text.split("\n")) if (l && !/^(!|Building|Current|end)/.test(l)) p.exec(l.trim());
  assert.deepEqual(again.spec().nodes[0].portSecurity, t.b.spec().nodes[0].portSecurity);
  for (const l of ["time", "type", "static"]) assert.equal(t.sw.exec(`no switchport port-security aging ${l}`).output, "");
  assert.doesNotMatch(t.priv.exec("show running-config").output, /aging/);
});

const mac99 = "switchport port-security mac-address 02:00:00:00:00:99";
const run = (t, ...lines) => { for (const l of lines) assert.equal(t.sw.exec(l).output, "", l); };
const shown = t => t.priv.exec("show port-security interface p1").output;

test("turning aging on, or typing an address again, starts a new period", () => {
  const t = make("switchport port-security aging time 2");
  t.talk();
  run(t, "no switchport port-security aging time"); t.b.advance(600); run(t, "switchport port-security aging time 2");
  assert.equal(t.secured().length, 1);
  const s = make("switchport port-security aging time 2", "switchport port-security aging static", mac99);
  s.b.advance(60); run(s, "no " + mac99); s.b.advance(600); run(s, mac99);
  assert.deepEqual(s.secured(), ["02:00:00:00:00:99"]);
});

test("an aged typed address frees its place, comes back without aging static, and is never counted as -1", () => {
  const t = make("switchport port-security maximum 1", "switchport port-security aging time 1", "switchport port-security aging static", mac99);
  t.b.advance(200);
  assert.match(shown(t), /configured 0, sticky 0, learned 0/);
  run(t, "no switchport port-security aging static");
  assert.deepEqual(t.secured(), ["02:00:00:00:00:99"]);
  run(t, "switchport port-security aging static"); t.b.advance(200);
  run(t, "switchport port-security mac-address 02:00:00:00:00:98");
  assert.deepEqual(t.secured(), ["02:00:00:00:00:98"]);
  assert.doesNotMatch(t.priv.exec("show running-config").output, /00:99/);
});

test("an aged typed address heard again is still one line, after reopening too", () => {
  const t = make("switchport port-security mac-address sticky");
  const own = t.b.state("A").interfaces.find(i => i.name === "eth0").mac;
  run(t, `switchport port-security mac-address ${own}`, "switchport port-security aging time 1", "switchport port-security aging static");
  t.b.advance(200); t.talk();
  const lines = text => text.split("\n").filter(l => l.includes(own));
  assert.equal(lines(t.priv.exec("show running-config").output).length, 1);
  assert.match(shown(t), /learned 0/);
  const saved = engineBackend(JSON.parse(JSON.stringify(t.b.spec())));
  assert.equal(lines(createSession(saved, "S", {mode: "priv"}).exec("show running-config").output).length, 1);
});

test("a sticky or typed address that takes an aged place removes only one typed line", () => {
  const one = "02:00:00:00:00:98", two = "02:00:00:00:00:99";
  const typed = m => "switchport port-security mac-address " + m;
  for (const next of ["sticky", "typed"]) {
    const t = make("switchport port-security maximum 2", typed(one), typed(two), "switchport port-security aging time 1", "switchport port-security aging static",
      ...(next === "sticky" ? ["switchport port-security mac-address sticky"] : []));
    t.b.advance(200);
    assert.deepEqual(t.secured(), []);
    if (next === "sticky") t.talk(); else assert.equal(t.sw.exec(typed("02:00:00:00:00:97")).output, "");
    t.priv.exec("write memory");
    const text = t.priv.exec("show running-config").output;
    const left = [one, two].filter(m => text.includes(typed(m) + "\n"));
    assert.equal(left.length, 1, next + "\n" + text);
  }
});
