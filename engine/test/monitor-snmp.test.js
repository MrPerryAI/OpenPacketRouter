import test from "node:test";
import assert from "node:assert/strict";
import {validateSpec, applySpec} from "../src/spec.js";
import {encodeSnmp, decodeSnmp} from "../src/snmp.js";
import {lab, start, after, act} from "./monitor-helpers.js";

test("SNMP messages are encoded as version 2c BER", () => {
  const bytes = encodeSnmp({community: "public", pdu: "get-request", requestId: 1, bindings: [{oid: "1.3.6.1.2.1.1.5.0"}]});
  assert.equal(Buffer.from(bytes).toString("hex"), "302602010104067075626c6963a01902010102010002010030 0e300c06082b060102010105000500".replace(/ /g, ""));
  assert.equal(decodeSnmp(bytes).community, "public");
  const big = {community: "c", pdu: "response", requestId: 70000, bindings: [{oid: "1.3.6.1.2.1.2.2.1.10.3", type: "counter", value: 4294967295}, {oid: "1.3.6.1.4.1.9999.1", type: "string", value: "x".repeat(300)}]};
  assert.deepEqual(decodeSnmp(encodeSnmp(big)).bindings, big.bindings);
});

test("snmpget and snmpwalk read well-known values over UDP 161", () => {
  const net = start(); after(net, 1);
  const seen = [];
  net.taps.add((node, ifname, f) => { if (f.ip?.udp?.payload?.snmp) seen.push(f.ip.udp); });
  const get = act(net, {do: "snmp", src: "PC", dst: "10.0.0.1", community: "netops", oid: "sysName"});
  assert.equal(get.ok, true);
  assert.deepEqual(get.bindings.map(b => [b.name, b.value]), [["sysName.0", "R1"]]);
  assert.equal(seen[0].dport, 161);
  assert.equal(seen[0].payload.snmp.community, "netops");   // readable on the wire
  assert.equal(act(net, {do: "snmp", src: "PC", dst: "10.0.0.1", community: "netops", oid: "sysLocation"}).bindings[0].value, "Rack 2");
  const walk = act(net, {do: "snmp", src: "PC", dst: "10.0.0.1", community: "netops", oid: "ifDescr", walk: true});
  assert.deepEqual(walk.bindings.map(b => [b.name, b.value]), [["ifDescr.1", "eth0"], ["ifDescr.2", "eth1"]]);
  const status = act(net, {do: "snmp", src: "PC", dst: "10.0.0.1", community: "netops", oid: "ifOperStatus", walk: true});
  assert.deepEqual(status.bindings.map(b => b.value), [1, 1]);
});

test("a wrong community or an access list gets no answer", () => {
  const net = start(); after(net, 1);
  assert.equal(act(net, {do: "snmp", src: "PC", dst: "10.0.0.1", community: "public", oid: "sysName"}).ok, false);
  const spec = lab();
  spec.nodes[1].acl = {lists: {"10": [{action: "permit", src: "10.0.0.10/32"}]}};
  spec.nodes[1].management.snmp.communities = [{name: "netops", access: "ro", acl: "10"}];
  const limited = start(spec); after(limited, 1);
  assert.equal(act(limited, {do: "snmp", src: "PC", dst: "10.0.0.1", community: "netops", oid: "sysName"}).ok, false);
  assert.equal(act(limited, {do: "snmp", src: "NMS", dst: "10.0.0.1", community: "netops", oid: "sysName"}).ok, true);
});

test("link and configuration changes send traps to UDP 162", () => {
  const net = start(); after(net, 8);
  net.setLink("R1:eth1", false); after(net, 3);
  net.setLink("R1:eth1", true); after(net, 3);
  const traps = () => net.node("NMS").monitorData.traps.map(t => [t.sysName, t.trap, t.ifName]);
  assert.deepEqual(traps().slice(-2), [["R1", "linkDown", "eth1"], ["R1", "linkUp", "eth1"]]);
  const next = structuredClone(net.spec);
  next.nodes[1].management.snmp.location = "Rack 3";
  applySpec(net, next); after(net, 3);
  assert.equal(traps().at(-1)[1], "configChange");
});

test("the monitoring server polls devices and keeps a history", () => {
  const net = start(); after(net, 20);
  const d = net.node("NMS").monitorData.devices["10.0.0.1"];
  assert.equal(d.reachable, true);
  assert.equal(d.sysName, "R1");
  assert.deepEqual(Object.values(d.interfaces).map(i => [i.name, i.oper]), [["eth0", "up"], ["eth1", "up"]]);
  assert.ok(Object.values(d.interfaces)[0].samples.length >= 3);
  assert.ok(Object.values(d.interfaces)[0].samples.at(-1).out > 0);   // bits per second
  net.setLink("R1:eth1", false); after(net, 12);
  assert.equal(Object.values(net.node("NMS").monitorData.devices["10.0.0.1"].interfaces)[1].oper, "down");
  net.setLink("SW:p1", false); after(net, 15);
  assert.equal(net.node("NMS").monitorData.devices["10.0.0.1"].reachable, false);
});

test("SNMP settings are checked", () => {
  const spec = lab();
  spec.nodes[1].management.snmp.communities[0].access = "admin";
  assert.ok(validateSpec(spec).errors.length);
});
