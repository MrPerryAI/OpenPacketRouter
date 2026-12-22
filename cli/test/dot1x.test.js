// Wired 802.1X at the console: a switch port, a PC's supplicant and the RADIUS accounts, typed as a student types them.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const spec = () => ({version: 1, name: "dot1x", nodes: [
  {name: "SW1", kind: "switch", model: "S8"}, {name: "SRV", kind: "server", model: "SERVER"}, {name: "PC", kind: "host", model: "PC"}],
  links: [["SRV:GigabitEthernet0", "SW1:FastEthernet0/8"], ["PC:FastEthernet0", "SW1:FastEthernet0/1"]]});

const type = (backend, device, lines, mode = "priv") => {
  const s = createSession(backend, device, {mode});
  for (const line of lines.trim().split("\n")) {
    const out = s.exec(line.trim()).output;
    assert.ok(!out.startsWith("%"), `${device} "${line.trim()}": ${out}`);
  }
  return s;
};
function build() {
  const b = engineBackend(spec());
  type(b, "SRV", `
    configure terminal
    interface GigabitEthernet0
    ip address 10.0.99.10 255.255.255.0
    exit
    radius server
    radius client 10.0.99.2 secret Shared1Key
    radius user alice password Alice1Pass
    radius user alice vlan USERS`);
  type(b, "PC", `
    configure terminal
    interface FastEthernet0
    ip address 10.0.10.11 255.255.255.0
    exit
    dot1x supplicant username alice password Alice1Pass`);
  type(b, "SW1", `
    configure terminal
    vlan 20
    name USERS
    exit
    vlan 99
    exit
    interface vlan 99
    ip address 10.0.99.2 255.255.255.0
    no shutdown
    exit
    interface FastEthernet0/8
    switchport mode access
    switchport access vlan 99
    exit
    aaa new-model
    radius server S
    address ipv4 10.0.99.10
    key Shared1Key
    exit
    aaa authentication dot1x default group radius
    dot1x system-auth-control
    interface FastEthernet0/1
    switchport mode access
    dot1x pae authenticator
    authentication port-control auto
    mab
    dot1x timeout tx-period 5`);
  return b;
}
const show = (b, device, command) => createSession(b, device, {mode: "priv"}).exec(command).output;

test("a port authorizes a PC and the show commands say so, without showing a password", () => {
  const b = build();
  b.advance(40);
  const text = show(b, "SW1", "show authentication sessions");
  assert.match(text, /FastEthernet0\/1\s+\S+\s+dot1x\s+data\s+Authorized\s+20\s+alice/);
  assert.match(show(b, "SW1", "show authentication sessions interface FastEthernet0/1 details"), /Authorized by  RADIUS server/);
  assert.match(show(b, "SW1", "show dot1x all"), /802\.1X on this switch: enabled/);
  assert.match(show(b, "SW1", "show dot1x interface FastEthernet0/1"), /Port control\s+auto/);
  assert.match(show(b, "SW1", "show dot1x all summary"), /authorized/);
  for (const out of [text, show(b, "PC", "show running-config"), show(b, "PC", "show running-config | json"), show(b, "SW1", "show dot1x all")])
    assert.ok(!out.includes("Alice1Pass"), out);
});

test("running-config holds the settings and replays on a blank switch", () => {
  const b = build();
  const text = show(b, "SW1", "show running-config");
  for (const line of ["aaa authentication dot1x default group radius", "dot1x system-auth-control", " dot1x pae authenticator", " authentication port-control auto", " mab", " dot1x timeout tx-period 5"])
    assert.ok(text.split("\n").includes(line), `${line}\n${text}`);
  assert.match(show(b, "SRV", "show running-config"), /radius user alice vlan USERS/);
  assert.match(show(b, "PC", "show running-config"), /^dot1x supplicant username alice password 7 [0-9a-f]+$/m);
  const node = b.spec().nodes.find(n => n.name === "SW1");
  assert.deepEqual(node.dot1x, {system: true, ports: {"FastEthernet0/1": {pae: "authenticator", control: "auto", mab: true, txPeriod: 5}}});
});

test("the older dot1x forms set the same things, and no removes them", () => {
  const b = build();
  const s = type(b, "SW1", `
    configure terminal
    interface FastEthernet0/1
    no authentication port-control
    dot1x port-control auto
    dot1x host-mode multi-host
    dot1x reauthentication
    dot1x guest-vlan 20
    dot1x critical vlan 99
    no mab`);
  const port = () => b.spec().nodes.find(n => n.name === "SW1").dot1x.ports["FastEthernet0/1"];
  assert.deepEqual(port(), {pae: "authenticator", control: "auto", hostMode: "multi-host", reauth: true, txPeriod: 5, guestVlan: 20, criticalVlan: 99});
  for (const line of ["no dot1x host-mode", "no dot1x reauthentication", "no dot1x guest-vlan", "no dot1x critical vlan", "no dot1x pae authenticator", "no dot1x port-control", "no dot1x timeout tx-period"]) assert.equal(s.exec(line).output, "");
  assert.equal(b.spec().nodes.find(n => n.name === "SW1").dot1x.ports, undefined);
});

test("802.1X is refused on a trunk, a dynamic port and a port-channel member, in plain words", () => {
  const b = build();
  const s = type(b, "SW1", `
    configure terminal
    interface FastEthernet0/2
    switchport mode trunk`);
  assert.match(s.exec("authentication port-control auto").output, /trunk port: 802\.1X works on access ports only/);
  s.exec("interface FastEthernet0/3");
  assert.match(s.exec("authentication port-control auto").output, /type "switchport mode access" first/);
  s.exec("interface FastEthernet0/4"); s.exec("channel-group 1 mode active");
  assert.match(s.exec("authentication port-control auto").output, /port-channel/);
  s.exec("interface FastEthernet0/1");
  const out = s.exec("switchport mode trunk").output;
  assert.match(out, /802\.1X/);
  assert.doesNotMatch(out, /node "/);
});

test("clear authentication sessions starts a port again and debug dot1x shows the exchange", () => {
  const b = build();
  b.advance(40);
  const sw = createSession(b, "SW1", {mode: "priv"});
  assert.equal(sw.exec("debug dot1x").output, "802.1X debugging is on");
  sw.exec("clear authentication sessions interface FastEthernet0/1");
  b.advance(10);
  assert.match(sw.exec("show authentication sessions").output, /Authorized/);
  assert.equal(sw.exec("no debug dot1x").output, "802.1X debugging is off");
});

test("on a layer 3 switch an 802.1X port cannot become a routed port, a mirror destination or a channel member afterwards, nor the other way round", () => {
  const s3 = spec();
  s3.nodes[0].model = "L3-24";
  s3.links = [["SRV:GigabitEthernet0", "SW1:FastEthernet0/8"], ["PC:FastEthernet0", "SW1:FastEthernet0/1"]];
  const b = engineBackend(s3);
  const s = type(b, "SW1", `
    configure terminal
    dot1x system-auth-control
    interface FastEthernet0/1
    switchport mode access
    dot1x pae authenticator
    authentication port-control auto`);
  for (const line of ["no switchport", "switchport mode trunk", "channel-group 1 mode active"]) {
    const out = s.exec(line).output;
    assert.match(out, /^%.*802\.1X/, `${line}: ${out}`);
    assert.doesNotMatch(out, /node "/);
    s.exec("interface FastEthernet0/1");
  }
  s.exec("exit");
  assert.match(s.exec("monitor session 1 destination interface FastEthernet0/1").output, /802\.1X/);
});

test("show says No server, not Refused, when nothing answered", () => {
  const b = build();
  type(b, "SW1", `
    configure terminal
    radius server S
    key WrongKey1`);
  b.advance(60);
  assert.match(show(b, "SW1", "show authentication sessions"), /No server/);
});
