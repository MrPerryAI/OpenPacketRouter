// Capture filters in Simulation: protocol, device and address together, remembered in the project.
import test from "node:test";
import assert from "node:assert/strict";
import {cleanCapture, frameAddresses, matchesCapture, addressProblem} from "../../studio/src/capture.js";
import {projectToFile, fileToProject} from "../../studio/src/store.js";
import {simulate} from "../../studio/src/sim.js";

const spec = {version: 1, nodes: [
  {name: "A", kind: "host", ifaces: {e: "10.0.0.1/24"}}, {name: "B", kind: "host", ifaces: {e: "10.0.0.2/24"}},
  {name: "C", kind: "host", ifaces: {e: "10.0.0.3/24"}}, {name: "SW", kind: "switch"},
], links: [["A:e", "SW:p1"], ["B:e", "SW:p2"], ["C:e", "SW:p3"]]};
const run = () => simulate(spec, [{do: "ping", src: "A", dst: "10.0.0.2"}, {do: "ping", src: "C", dst: "10.0.0.2"}]).steps;

test("device, address and protocol narrow the list together", () => {
  const steps = run(), pick = c => steps.filter(st => matchesCapture(cleanCapture(c), st));
  assert.equal(pick({}).length, steps.length);
  assert.ok(pick({device: "C"}).length > 0 && pick({device: "C"}).every(st => st.from === "C" || st.to === "C"));
  const fromA = pick({address: "10.0.0.1"});
  assert.ok(fromA.length > 0 && fromA.every(st => st.addrs.includes("10.0.0.1")));
  assert.ok(fromA.some(st => st.kind === "arp"), "ARP is found by the address it asks from");
  assert.equal(pick({device: "C", address: "10.0.0.1"}).length, fromA.filter(st => st.from === "C" || st.to === "C").length);
  const icmp = pick({hide: ["arp"], device: "C"});
  assert.ok(icmp.length > 0 && icmp.every(st => st.kind !== "arp"));
  assert.equal(pick({address: "10.0.0.0/24"}).length, pick({address: "10.0.0.3/8"}).length);
  const mac = steps[0].addrs.find(a => a.includes(":"));
  assert.ok(pick({address: mac.toUpperCase()}).length > 0);
});

test("addresses of every layer are collected, and an encrypted packet keeps its inside to itself", () => {
  assert.deepEqual(frameAddresses({src: "02:00:00:00:00:01", dst: "02:00:00:00:00:02", ip6: {src: "2001:DB8:0::1", dst: "ff02::1"}}), ["02:00:00:00:00:01", "02:00:00:00:00:02", "2001:db8::1", "ff02::1"]);
  assert.deepEqual(frameAddresses({ip: {src: "1.1.1.1", dst: "2.2.2.2", gre: {inner: {src: "10.0.0.1", dst: "10.0.0.2"}}}}), ["1.1.1.1", "2.2.2.2", "10.0.0.1", "10.0.0.2"]);
  assert.deepEqual(frameAddresses({ip: {src: "1.1.1.1", dst: "2.2.2.2", esp: {inner: {src: "10.0.0.1", dst: "10.0.0.2"}}}}), ["1.1.1.1", "2.2.2.2"]);
});

test("an address that is not one is said so and filters nothing", () => {
  assert.equal(addressProblem(""), "");
  assert.equal(addressProblem("10.0.0.1"), "");
  assert.equal(addressProblem("10.0.0.0/24"), "");
  assert.match(addressProblem("printer"), /IPv4, IPv6 or MAC address/);
  assert.equal(matchesCapture(cleanCapture({address: "printer"}), {kind: "arp", from: "A", to: "B", addrs: []}), true);
});

test("the filters are kept in the project file, and nonsense in one is dropped", () => {
  const capture = {hide: ["arp"], device: "C", address: "10.0.0.1"};
  const text = projectToFile({spec, capture});
  assert.deepEqual(fileToProject(text).capture, capture);
  assert.equal("capture" in JSON.parse(projectToFile({spec, capture: cleanCapture({})})), false);
  const odd = JSON.parse(text); odd.capture = {hide: "arp", device: 7, address: {}};
  assert.equal(fileToProject(JSON.stringify(odd)).capture, undefined);
});

test("the front panel of a device that is off shows no link on either end", async () => {
  const {portsOf} = await import("../../studio/src/ports.js");
  const off = {...spec, nodes: spec.nodes.map(n => n.name === "SW" ? {...n, powerOff: true} : n)};
  for (const name of ["A", "SW"]) {
    const [row] = portsOf(off.nodes.find(n => n.name === name), off);
    assert.deepEqual([row.status, row.led, row.reason], ["notconnect", "off", "SW is turned off"]);
  }
});
