// "Check my work" in the two IoT labs: every right way of writing the access list passes, and a list that leaves a way in does not.
import test from "node:test";
import assert from "node:assert/strict";
import {loadDefs, freshBackend, prepare, applyConfig} from "../../tools/ccna-labs/lib.mjs";
import {runPracticeChecks} from "../src/checks.js";

const defs = await loadDefs();
const metres = layout => layout && Object.fromEntries(Object.entries(layout).map(([n, p]) => [n, {x: p.x / 4, y: p.y / 4}]));

/** The lab's answer with R1's access list and where it is applied replaced by `list`; returns what is not done. */
function left(id, list) {
  const def = defs.find(d => d.id === id), backend = freshBackend(def), {sessions} = prepare(def, backend);
  const router = def.answer.R1.slice(0, def.answer.R1.indexOf("ip access-list"));
  const {refused} = applyConfig({...def.answer, R1: router.trim() ? `${router}exit\n${list}` : list}, backend, sessions);
  assert.deepEqual(refused, [], list);
  return runPracticeChecks(backend.exportSpec(), {layout: metres(def.layout)}).filter(r => r.status !== "done").map(r => r.text);
}
const named = (lines, port, way = "in") => `ip access-list X\n${lines}\npermit ip any any\nexit\ninterface ${port}\nip access-group X ${way}`;

const RIGHT = {
  "net-24-iot": {
    "the guide's list": named("deny ip 10.24.30.0/24 10.24.10.0/24", "gi0/0.30"),
    "from anywhere to the office": named("deny ip any 10.24.10.0/24", "gi0/0.30"),
    "on the way out to the office": named("deny ip 10.24.30.0/24 10.24.10.0/24", "gi0/0.10", "out"),
    "numbered": "access-list 101 deny ip 10.24.30.0 0.0.0.255 10.24.10.0 0.0.0.255\naccess-list 101 permit ip any any\ninterface gi0/0.30\nip access-group 101 in",
    "standard, on the way out": "access-list 1 deny 10.24.30.0 0.0.0.255\naccess-list 1 permit any\ninterface gi0/0.10\nip access-group 1 out",
  },
  "net-25-plant-network": {
    "the guide's list": named("deny ip 10.25.10.0/24 10.25.20.0/24", "gi0/0.10"),
    "on the way out to the plant": named("deny ip 10.25.10.0/24 10.25.20.0/24", "gi0/0.20", "out"),
    "numbered": "access-list 101 deny ip 10.25.10.0 0.0.0.255 10.25.20.0 0.0.0.255\naccess-list 101 permit ip any any\ninterface gi0/0.10\nip access-group 101 in",
    "standard, on the way out": "access-list 1 deny 10.25.10.0 0.0.0.255\naccess-list 1 permit any\ninterface gi0/0.20\nip access-group 1 out",
  },
};
const WRONG = {
  "net-24-iot": {
    "only ping stopped": named("deny icmp 10.24.30.0/24 10.24.10.0/24", "gi0/0.30"),
    "only the lamp stopped": named("deny ip 10.24.30.22/32 10.24.10.0/24", "gi0/0.30"),
    "only TCP stopped": named("deny tcp 10.24.30.0/24 10.24.10.0/24", "gi0/0.30"),
  },
  "net-25-plant-network": {
    "only one office PC stopped": named("deny ip 10.25.10.21/32 10.25.20.0/24", "gi0/0.10"),
    "only Modbus stopped": named("deny tcp any 10.25.20.10/32:502", "gi0/0.10"),
  },
};
for (const [id, lists] of Object.entries(RIGHT)) for (const [what, list] of Object.entries(lists))
  test(`${id} passes with ${what}`, () => assert.deepEqual(left(id, list), []));
for (const [id, lists] of Object.entries(WRONG)) for (const [what, list] of Object.entries(lists))
  test(`${id} does not pass with ${what}`, () => assert.notDeepEqual(left(id, list), []));
