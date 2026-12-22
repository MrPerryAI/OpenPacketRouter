// Power over Ethernet in the Studio: what a newly placed device gets, and how a device with no power is shown.
import test from "node:test";
import assert from "node:assert/strict";
import {addNode, addLink} from "../../studio/src/editor.js";
import {portsOf, unpoweredNames} from "../../studio/src/ports.js";
import {Live} from "../../studio/src/live/project.js";

const blank = {version: 1, nodes: [], links: []};
const place = (spec, kind, name, model) => addNode(spec, kind, name, model);

test("a newly placed phone or access point has no supply of its own; other devices say nothing about power", () => {
  for (const [model, name] of [["IP-PHONE", "PH1"], ["AP", "AP1"], ["LAP", "LAP1"]])
    assert.equal(place(blank, "host", name, model).nodes[0].powerAdapter, false, model);
  assert.equal("powerAdapter" in place(blank, "host", "PC1", "PC").nodes[0], false);
});

test("the running network reports PoE and which devices have no power, and the port list says why a link is down", () => {
  let spec = place(place(place(blank, "switch", "SW1", "S8-PoE"), "host", "PH1", "IP-PHONE"), "host", "PH2", "IP-PHONE");
  spec = addLink(spec, "PH1", "SW1", "FastEthernet0", "FastEthernet0/1");
  spec = addLink(spec, "PH2", "SW1", "FastEthernet0", "FastEthernet0/2");
  spec.nodes[0].poe = {"FastEthernet0/2": {mode: "never"}};
  const live = new Live({manual: true});
  live.build(spec, []);
  const devices = live.analysis().devices;
  assert.equal(devices.SW1.poe.ports[0].status, "on"); assert.equal(devices.SW1.poe.budget, 67);
  assert.deepEqual([...unpoweredNames(devices)], ["PH2"]);
  const rows = portsOf(spec.nodes[0], spec, {unpowered: unpoweredNames(devices)});
  assert.deepEqual([rows[1].status, rows[1].led, rows[1].reason], ["notconnect", "off", "PH2 has no power"]);
  assert.equal(rows[0].status, "connected");
});
