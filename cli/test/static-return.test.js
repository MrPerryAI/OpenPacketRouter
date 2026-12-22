// The finished GRE lab loses its provider link and gets it back: the static default route and the tunnel return.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {loadDefs, applyConfig, startSpec} from "../../tools/ccna-labs/lib.mjs";
import {engineBackend} from "../src/backends/engine.js";

const def = (await loadDefs()).find(d => d.id === "ensa-14-gre-tunnel");
function lab() {
  const backend = engineBackend(startSpec(def));
  assert.deepEqual(applyConfig(def.answer, backend).refused, []);
  const consoles = {};
  return (name, ...lines) => {
    if (!consoles[name]) { consoles[name] = createSession(backend, name); consoles[name].exec("enable"); }
    return lines.map(l => consoles[name].exec(l).output).join("\n");
  };
}
const routes = run => run("HQ", "show ip route").split("\n").filter(l => /^\S.*\d+\.\d+\.\d+\.\d+/.test(l)).map(l => l.replace(/, [\d:]+,/, ",")).sort();

test("shutdown and no shutdown on the provider link leave HQ routing as a freshly built network does", () => {
  const live = lab(), fresh = lab();
  fresh("HQ", "wait 200");
  live("HQ", "wait 100", "configure terminal", "interface g0/1", "shutdown", "end", "wait 60");
  assert.doesNotMatch(live("HQ", "show ip route"), /0\.0\.0\.0\/0/);
  assert.match(live("HQ", "show running-config"), /ip route 0\.0\.0\.0 0\.0\.0\.0 203\.0\.113\.2/);
  live("HQ", "configure terminal", "interface g0/1", "no shutdown", "end", "wait 120");
  assert.deepEqual(routes(live), routes(fresh));
  assert.match(live("HQ", "show interfaces tunnel 0"), /line protocol is up/);
  assert.match(live("HQ", "ping 172.16.14.2"), /[1-9]\d* answered/);
});
