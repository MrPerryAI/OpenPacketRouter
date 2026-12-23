import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {Network} from "../../engine/src/index.js";
import {snapshotDevices} from "../../studio/src/sim.js";

function devices(path, edit = () => {}) {
  const spec = JSON.parse(fs.readFileSync(new URL("../../validate/"+path,import.meta.url)));
  edit(spec);
  const net = Network.fromSpec(spec);
  net.run(25);
  return snapshotDevices(net);
}

test("Studio lists a switch's LLDP neighbors and marks a native subinterface", () => {
  const {SW2} = devices("lldp/lldp-bridge.net");
  assert.deepEqual(SW2.lldp.map(x=>x.sysName),["R4","R5"]);
  const {R} = devices("intervlan/native.json");
  assert.deepEqual(R.ifaces.filter(i=>i.native).map(i=>i.name),["eth0.10"]);
});

test("Studio identifies the stub area and authentication without exposing the key", () => {
  const {R1} = devices("ospf/ospf-stub.net");
  const port = R1.ospf.interfaces.find(i=>i.iface==="eth0");
  assert.equal(port.areaType,"stub");
  assert.equal(port.authentication,"md5");
  assert.doesNotMatch(JSON.stringify(R1.ospf),/testkey/);
});

test("Studio shows an address conflict alongside the lease", () => {
  const {SRV} = devices("dhcp/dhcp-lan.json", spec => {
    spec.nodes[1].services.dhcp.range = ["10.0.0.9","10.0.0.12"];
  });
  assert.equal(SRV.dhcpConflicts[0].ip,"10.0.0.9");
  assert.ok(SRV.dhcpBindings.some(x=>x.ip==="10.0.0.10"));
});
