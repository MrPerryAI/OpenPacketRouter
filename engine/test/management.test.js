import test from "node:test";
import assert from "node:assert/strict";
import {ACTIONS, loadSpec, runActions, validateActions, validateSpec} from "../src/spec.js";
import {captureStartup, credentialDigest, obscurePassword} from "../src/management.js";

const setup = () => ({
  nodes: [
    {name: "PC", kind: "host", ifaces: {eth0: "192.0.2.10/24"}},
    {name: "SW", kind: "switch", vlans: {p1: {access: 1}, p2: {access: 1}}, ifaces: {vlan1: "192.0.2.2/24"}},
    {name: "R", kind: "router", ifaces: {eth0: "192.0.2.1/24"}, lldp: {txInterval: 2}},
  ],
  links: [["PC:eth0", "SW:p1"], ["R:eth0", "SW:p2"]],
});

test("management authentication uses the TCP state machine and protocol-specific payloads", () => {
  const spec = setup();
  spec.nodes[1].management = {domainName: "lab.test", rsa: 2048, sshVersion: 2,
    users: {student: {secret: credentialDigest("packet-lesson")}},
    vty: {last: 4, transport: "all", login: "local", accessClass: "VTY"}};
  spec.nodes[1].acl = {lists: {VTY: [{action: "permit", src: "192.0.2.10"}]}};
  assert.equal(credentialDigest("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  const net = loadSpec(spec), frames = [];
  net.taps.add((_node, _port, f) => { if (f.ip?.tcp) frames.push(f.ip.tcp); });
  const action = {do: "management", src: "PC", dst: "192.0.2.2", stage: "authenticate", username: "student"};

  assert.equal(ACTIONS.management.run(net, {...action, protocol: "telnet", password: "packet-lesson"}).ok, true);
  net.settle();
  assert.deepEqual(frames.slice(0, 4).map(t => t.flags), ["S", "SA", "A", "PA"]);
  assert.ok(frames.some(t => t.dport === 23 && t.data === "student\r\npacket-lesson\r\n"));
  assert.ok(frames.some(t => t.flags === "FA"));

  frames.length = 0;
  assert.equal(ACTIONS.management.run(net, {...action, protocol: "ssh", digest: credentialDigest("packet-lesson"), length: 13}).ok, true);
  net.settle();
  const encrypted = frames.filter(t => t.dport === 22 && t.len);
  assert.ok(encrypted.length > 0);
  assert.ok(encrypted.every(t => Array.isArray(t.data) && t.data.length === t.len && t.data.every(b => b >= 0 && b <= 255)));
  assert.doesNotMatch(JSON.stringify(frames), /packet-lesson|student/);

  const refused = ACTIONS.management.run(net, {...action, src: "R", stage: "probe", protocol: "telnet"});
  assert.equal(refused.ok, false);
  assert.equal(refused.error, "refused");
});

test("a saved Telnet password is sealed, and sends the same frames as one saved in the older readable form", () => {
  const spec = setup();
  spec.nodes[2].management = {vty: {last: 4, transport: "telnet", login: "password", password: "packet-lesson"}};
  const action = {do: "management", src: "PC", dst: "192.0.2.1", stage: "authenticate", protocol: "telnet"};
  const trace = credential => {
    const net = loadSpec(spec), sent = [];
    net.taps.add((node, port, f) => sent.push(`${net.time} ${node.name}:${port} ${JSON.stringify(f)}`));
    const result = ACTIONS.management.run(net, {...action, ...credential});
    net.settle();
    return {result, sent};
  };
  const sealed = trace({sealed: obscurePassword("packet-lesson")}), older = trace({password: "packet-lesson"});
  assert.equal(sealed.result.ok, true);
  assert.deepEqual(sealed, older);
  assert.equal(trace({sealed: obscurePassword("wrong")}).result.ok, false);
  const valid = credential => validateActions([{...action, ...credential}], spec).ok;
  assert.equal(valid({sealed: obscurePassword("packet-lesson")}), true);
  assert.equal(valid({password: "packet-lesson"}), true);
  assert.equal(valid({}), false);
  for (const sealedValue of ["zz", "packet-lesson", obscurePassword("two\nlines"), obscurePassword("x".repeat(129)), "ff"])
    assert.equal(valid({sealed: sealedValue}), false, sealedValue);
});

test("reload flaps carrier for one simulated second and replaces only the rebooting device", () => {
  const spec = setup();
  spec.nodes[2].startupConfig = captureStartup(spec, "R");
  spec.nodes[2].ifaces.eth0 = "192.0.2.3/24";
  spec.nodes[2].lldp.txInterval = 4;
  const net = loadSpec(spec);
  net.run(3);
  const original = net.node("R"), other = net.node("SW");
  const mac = original.ifaces.eth0.mac;
  net.setLink("PC:eth0", false);
  const start = net.time;
  net._after(0.5, () => assert.equal(net.links[1].up, false));
  const result = ACTIONS.reload.run(net, {src: "R"});
  assert.deepEqual(result, {ok: true, device: "R"});
  assert.equal(net.time - start, 1);
  assert.notEqual(net.node("R"), original);
  assert.equal(net.node("SW"), other);
  assert.equal(net.node("R").ifaces.eth0.ip, "192.0.2.1");
  assert.equal(net.node("R").ifaces.eth0.mac, mac);
  assert.equal(net.node("R").lldp.txInterval, 2);
  assert.equal(net.node("R").lldp.started, true);
  assert.deepEqual(net.links.map(l => l.up), [false, true]);
  assert.deepEqual(net.trace.filter(r => r.event === "link-down" || r.event === "link-up").map(r => [r.event, r.t]), [
    ["link-down", start], ["link-up", start + 1],
  ]);
  const owners = [];
  net.taps.add((node, _port, f) => { if (f.type === "lldp") owners.push(node); });
  net.run(12);
  assert.ok(owners.length > 0);
  assert.ok(owners.every(n => n === net.node("R")));

  const actions = [{do: "reload", src: "R"}, {do: "ping", src: "PC", dst: "192.0.2.1"}];
  assert.deepEqual(runActions(spec, actions), runActions(spec, actions));
  assert.equal(runActions(spec, actions)[1].result.ok, true);
});

test("reload keeps external cuts and saved snapshots are validated before loss of carrier", () => {
  const spec = setup();
  const net = loadSpec(spec);
  net.setLink("R:eth0", false);
  ACTIONS.reload.run(net, {src: "R"});
  assert.equal(net.links[1].up, false);

  spec.nodes[2].startupConfig = {node: {name: "R", kind: "router", ifaces: {eth0: "bad"}}};
  const invalid = loadSpec(spec);
  assert.throws(() => ACTIONS.reload.run(invalid, {src: "R"}), /Cannot boot/);
  assert.equal(invalid.links[1].up, true);
  spec.nodes[2].startupConfig.node.startupConfig = null;
  assert.equal(validateSpec(spec).ok, false);
});
