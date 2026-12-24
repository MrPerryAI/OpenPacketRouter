// One list of prompt words for a computer: the CLI tab, opr-cli and Studio's Command Prompt.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession, compile, DEFINITIONS} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {PC_WORDS, pcLine} from "../src/pc-words.js";

test("every command for a computer starts with a listed word", () => {
  const missing = compile(DEFINITIONS).commands.filter(c => (!c.kinds || c.kinds.includes("host") || c.kinds.includes("server")) && c.modes.includes("user"))
    .map(c => c.syntax.split(" ")[0]).filter(word => !PC_WORDS.has(word));
  assert.deepEqual([...new Set(missing)], []);
});

test("arp alone and ssh user@address work at the prompt as on a PC", () => {
  const backend = engineBackend({version: 1, nodes: [{name: "PC", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "S", kind: "server", ifaces: {eth0: "10.0.0.2/24"}}],
    links: [["PC:eth0", "S:eth0"]]});
  const pc = createSession(backend, "PC");
  pc.exec("ping 10.0.0.2");
  assert.equal(pc.exec("arp").output, pc.exec("arp -a").output);
  assert.match(pc.exec("arp -a").output, /10\.0\.0\.2 /);
  assert.equal(pc.exec("ssh ana@10.0.0.2").output, pc.exec("ssh -l ana 10.0.0.2").output);
  assert.equal(pcLine("ssh -l ana 10.0.0.2"), "ssh -l ana 10.0.0.2");
  for (const line of ["arp -g", "arp /a", "ARP /A", "arp -A"]) assert.equal(pc.exec(line).output, pc.exec("arp -a").output, line);
});
