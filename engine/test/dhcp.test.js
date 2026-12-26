import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {runActions, validateSpec} from "../src/index.js";

const spec = JSON.parse(fs.readFileSync(new URL("../../validate/dhcp/dhcp-lan.json", import.meta.url)));

test("DORA: two broadcasts out, two unicast answers back, and the client's one ARP check", () => {
  assert.ok(validateSpec(spec).ok);
  const [r1, r2] = runActions(spec, [{do: "dhcp", src: "PC1"}, {do: "dhcp", src: "PC2"}], {trace: true});
  assert.deepEqual(r1.result, {ok: true, ip: "10.0.0.100", server: "10.0.0.1", lease: 3600});
  assert.equal(r1.frames["PC1:eth0>SW:p2"], 3);         // DISCOVER, REQUEST, the ARP check of the new address
  assert.equal(r1.frames["SW:p4>BYST:eth0"], 3);        // all three broadcasts reach the bystander
  assert.equal(r1.frames["SRV:eth0>SW:p1"], 2);         // OFFER, ACK
  assert.equal(r1.frames["SW:p3>PC2:eth0"], 3);         // ... but the answers are unicast: PC2 sees only broadcasts
  assert.ok(!r1.trace.some(e => e.event === "arp-request"));
  // the pool has one address: PC2 tries three times and gives up
  assert.deepEqual(r2.result, {ok: false, error: "no offer"});
  assert.equal(r2.frames["PC2:eth0>SW:p3"], 3);
});

test("a bound client can use its address", () => {
  const [, r] = runActions(spec, [{do: "dhcp", src: "PC1"}, {do: "ping", src: "PC1", dst: "10.0.0.9"}]);
  assert.equal(r.result.ok, true);
});

test("through a relay: unicast to the server from giaddr, answers unicast to the client (dnsmasq relay mode)", () => {
  const relay = JSON.parse(fs.readFileSync(new URL("../../validate/dhcp/dhcp-relay.json", import.meta.url)));
  assert.ok(validateSpec(relay).ok);
  const [r] = runActions(relay, [{do: "dhcp", src: "PC1"}]);
  assert.deepEqual(r.result, {ok: true, ip: "10.1.0.100", server: "10.0.0.1", lease: 1800});   // the relayed pool's own lease, not the first pool's
  assert.equal(r.frames["SWL:p3>LAN-B:eth0"], 3);       // only the client's DISCOVER, REQUEST and ARP check are broadcast on the LAN
  assert.equal(r.frames["SWC:p3>CORE-B:eth0"], 2);      // router ARPs "tell 10.1.0.1", so the server ARPs for its gateway too
  assert.equal(r.frames["R:core>SWC:p1"], 4);           // ARP request, ARP reply, two relayed requests
});

test("DHCP skips inclusive exclusions for both local and relayed pools", () => {
  const relay = JSON.parse(fs.readFileSync(new URL("../../validate/dhcp/dhcp-relay.json", import.meta.url)));
  const server = relay.nodes.find(n => n.services?.dhcp);
  server.services.dhcp.pools[0].range = ["10.1.0.100", "10.1.0.104"];
  server.services.dhcpExcluded = [["10.1.0.99", "10.1.0.102"], ["10.1.0.103", "10.1.0.103"]];
  const [remote] = runActions(relay, [{do: "dhcp", src: "PC1"}]);
  assert.equal(remote.result.ip, "10.1.0.104");

  const local = structuredClone(spec), own = local.nodes.find(n => n.services?.dhcp);
  own.services.dhcp.range = ["10.0.0.100", "10.0.0.104"];
  own.services.dhcpExcluded = [["10.0.0.100", "10.0.0.101"], ["10.0.0.103", "10.0.0.104"]];
  const [first, second] = runActions(local, [{do: "dhcp", src: "PC1"}, {do: "dhcp", src: "PC2"}]);
  assert.equal(first.result.ip, "10.0.0.102");
  assert.deepEqual(second.result, {ok: false, error: "no offer"});
});

test("DHCP skips an occupied address and records the conflict",()=>{
 const s=structuredClone(spec);s.nodes[1].services.dhcp.range=["10.0.0.9","10.0.0.10"]; delete s.nodes[1].services.dhcpPing;
 const [r]=runActions(s,[{do:"dhcp",src:"PC1"}],{trace:true});
 assert.equal(r.result.ip,"10.0.0.10");
 assert.ok(r.trace.some(t=>t.event==="dhcp" && /conflict/.test(t.detail)));
});

test("an address in another VLAN is not a local DHCP conflict",()=>{
 const s=structuredClone(spec);
 s.nodes[0].vlans={p1:{access:10},p2:{access:10},p4:{access:20}};
 s.nodes[1].services.dhcp.range=["10.0.0.9","10.0.0.10"];
 const [r]=runActions(s,[{do:"dhcp",src:"PC1"}]);
 assert.equal(r.result.ip,"10.0.0.9");
});
