import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const ask = (kind, model, mode, line) => createSession(engineBackend({version: 1, nodes: [{kind, name: "X", model}], links: []}), "X", {mode}).exec(line).output;
const line = (text, word) => text.split("\n").find(l => l.trim().split(/\s+/)[0] === word) ?? "";

test("? describes a command, not another command that ends in the same word", () => {
  const priv = ask("router", "R4331", "priv", "?"), config = ask("switch", "S2960", "config", "?");
  assert.match(line(priv, "ssh"), /Open/);            // not "show ssh"
  assert.match(line(priv, "delete"), /Remove a file/); // not "del" on a server
  assert.match(line(config, "login"), /Sign-in/);     // not "banner login"
  assert.match(line(config, "vlan"), /Create a VLAN/); // not "interface vlan"
  assert.match(line(config, "lacp"), /of this switch/);
  assert.match(line(ask("switch", "S2960", "config-if", "?"), "lacp"), /of this port/);
  assert.match(line(ask("host", "PC", "priv", "?"), "mail"), /Send a message/);
  assert.doesNotMatch(line(ask("server", "SERVER", "config", "?"), "ntp"), /from a network time server/);   // a server only serves time
  assert.match(line(ask("router", "R4331", "priv", "show ?"), "ssh"), /List open SSH/);
});

test("no command's help only repeats the command", () => {
  for (const [kind, model] of [["router", "R4331"], ["switch", "S2960"], ["switch", "L3-24"], ["host", "PC"], ["server", "SERVER"]])
    for (const mode of ["priv", "config", "config-if"]) for (const l of ask(kind, model, mode, "?").split("\n")) {
      const [word, ...help] = l.trim().split(/\s+/);
      assert.notEqual(help.join(" "), word, `${model} ${mode}`);
    }
});

test("a layer 2 switch says that it has no DHCP service, not that routing is missing", () => {
  for (const l of ["service dhcp", "no service dhcp"]) {
    assert.match(ask("switch", "S2960", "config", l), /^% This switch model has no DHCP server/);
    assert.equal(ask("switch", "L3-24", "config", l), "");
  }
});
