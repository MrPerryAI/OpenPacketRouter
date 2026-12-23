import assert from "node:assert/strict";
import {loadSpec, validateSpec, ACTIONS} from "../src/spec.js";

export const clone = o => JSON.parse(JSON.stringify(o));
/** NMS (server) and PC on a switch, router R1 with a second LAN behind it holding SRV. */
export const lab = () => ({
  nodes: [
    {name: "SW", kind: "switch"},
    {name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/24", eth1: "10.0.1.1/24"},
      management: {snmp: {communities: [{name: "netops", access: "ro"}], location: "Rack 2", contact: "helpdesk",
        hosts: [{address: "10.0.0.10", community: "netops"}], traps: ["link", "config"]}}},
    {name: "NMS", kind: "server", ifaces: {eth0: "10.0.0.10/24"}, gw: "10.0.0.1", services: {monitor: {interval: 5, devices: [{address: "10.0.0.1", community: "netops"}]}, netflow: 2055}},
    {name: "PC", kind: "host", ifaces: {eth0: "10.0.0.20/24"}, gw: "10.0.0.1"},
    {name: "SRV", kind: "server", ifaces: {eth0: "10.0.1.20/24"}, gw: "10.0.1.1"},
  ],
  links: [["SW:p1", "R1:eth0"], ["SW:p2", "NMS:eth0"], ["SW:p3", "PC:eth0"], ["R1:eth1", "SRV:eth0"]],
});
export function start(spec = lab()) {
  assert.deepEqual(validateSpec(spec).errors, []);
  return loadSpec(spec);
}
export const after = (net, seconds) => net.run(net.time + seconds);
export const act = (net, a) => { const r = ACTIONS[a.do].run(net, a); net.settle(a.settle ?? 1); return r; };
