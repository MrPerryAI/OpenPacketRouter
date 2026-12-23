// The commands of the small devices, the MQTT broker and Modbus (commands/iot.json), typed at device consoles, and their
// practice checks. The network is the one a student builds: devices and a broker on one subnet, a PC on another.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {runPracticeChecks} from "../src/checks.js";
import {validateSpec} from "../../engine/src/spec.js";

const thing = (name, model, ip, extra = {}) => ({name, kind: "host", model, ifaces: {FastEthernet0: ip}, gw: "192.168.20.1", ...extra});
const spec = () => ({version: 1, nodes: [
  {name: "R1", kind: "router", model: "R2", ifaces: {"GigabitEthernet0/0": "192.168.20.1/24", "GigabitEthernet0/1": "192.168.10.1/24"}},
  {name: "SW", kind: "switch"},
  {name: "Broker", kind: "server", ifaces: {eth0: "192.168.20.10/24"}, gw: "192.168.20.1", services: {mqtt: {}}},
  thing("Lamp", "IOT-LAMP", "192.168.20.21/24", {iot: {broker: "192.168.20.10"}}),
  thing("Motion", "IOT-MOTION", "192.168.20.22/24", {iot: {broker: "192.168.20.10"}}),
  thing("Temp", "IOT-TEMP", "192.168.20.23/24"),
  thing("Plc", "IOT-PLC", "192.168.20.30/24"),
  thing("Panel", "IOT-HMI", "192.168.20.31/24", {iot: {plc: "192.168.20.30"}}),
  {name: "PC", kind: "host", ifaces: {eth0: "192.168.10.5/24"}, gw: "192.168.10.1"}],
  links: [["R1:GigabitEthernet0/0", "SW:p1"], ["Broker:eth0", "SW:p2"], ["Lamp:FastEthernet0", "SW:p3"], ["Motion:FastEthernet0", "SW:p4"],
    ["Temp:FastEthernet0", "SW:p5"], ["Plc:FastEthernet0", "SW:p6"], ["Panel:FastEthernet0", "SW:p7"], ["PC:eth0", "R1:GigabitEthernet0/1"]]});

function lab(source = spec()) {
  const backend = engineBackend(source), sessions = {};
  const session = device => sessions[device] ||= createSession(backend, device, {mode: "priv"});
  const ask = (device, line) => session(device).exec(line).output;
  const set = (device, ...lines) => {
    ask(device, "configure terminal");
    for (const line of lines) assert.doesNotMatch(ask(device, line), /^%/m, `${device}: ${line}`);
    ask(device, "end");
  };
  return {backend, ask, set};
}

test("a rule in the broker switches the lamp when the sensor sees movement", () => {
  const {ask, set} = lab();
  set("Broker", "mqtt rule home/motion/state = on send on home/lamp/set");
  ask("PC", "wait 15");
  assert.match(ask("Lamp", "show device"), /Light: off/);
  ask("Motion", "sense motion");
  ask("Motion", "wait 1");
  assert.match(ask("Lamp", "show device"), /Light: on/);
  assert.match(ask("Broker", "show mqtt"), /1\. when home\/motion\/state = on, send on to home\/lamp\/set/);
  ask("Motion", "wait 12");
  assert.match(ask("Motion", "show device"), /Movement: no/);
});

test("mosquitto_pub and mosquitto_sub sign in, publish and hear", () => {
  const {ask, set} = lab();
  set("Broker", "mqtt user ann secret7");
  for (const name of ["Lamp", "Motion"]) set(name, "iot login ann secret7");
  ask("PC", "wait 15");
  assert.match(ask("PC", "mosquitto_sub -h 192.168.20.10 -t home/# -W 2"), /not authorized/);
  assert.match(ask("PC", "mosquitto_sub -h 192.168.20.10 -t home/lamp/state -u ann -P secret7 -C 1 -v"), /^home\/lamp\/state off$/m);
  assert.equal(ask("PC", "mosquitto_pub -h 192.168.20.10 -t home/lamp/set -m on -q 1 -u ann -P secret7"), "");
  assert.match(ask("Lamp", "show device"), /Light: on/);
  assert.match(ask("PC", "mosquitto_pub -h 192.168.20.10 -t a -m b"), /not authorized/);
  assert.match(ask("PC", "mosquitto_pub -t a -m b"), /with -h/);
});

test("Modbus reads and writes, and the panel shows the PLC", () => {
  const {ask} = lab();
  ask("PC", "wait 8");
  assert.match(ask("PC", "modbus write 192.168.20.30 register 1 40 41"), /registers 1 to 2 written/);
  assert.match(ask("PC", "modbus read 192.168.20.30 registers 0 3"), /register 1: 40\nregister 2: 41/);
  assert.match(ask("PC", "modbus write 192.168.20.30 coil 2 on"), /coil 2 is now on/);
  ask("Plc", "sense input 0 on");
  assert.match(ask("PC", "modbus read 192.168.20.30 inputs 0 2"), /input 0: on\ninput 1: off/);
  assert.match(ask("PC", "modbus read 192.168.20.30 coils 3 4"), /exception 2/);
  assert.match(ask("Panel", "write output 0 on"), /Outputs: 0=on/);
  ask("Panel", "wait 6");
  assert.match(ask("Panel", "show device"), /Registers: 0=0 {2}1=40 {2}2=41/);
});

test("the settings are written in the running configuration and can be typed back", () => {
  const {backend, ask, set} = lab();
  set("Broker", "mqtt user ann secret7", "mqtt rule home/+/state >= 25 send on home/fan/set");
  set("Temp", "iot broker 192.168.20.10", "iot login ann secret7", "iot topic room/temp");
  const saved = backend.spec();
  assert.equal(validateSpec(saved).ok, true);
  assert.deepEqual(saved.nodes[5].iot, {broker: "192.168.20.10", username: "ann", password: "secret7", topic: "room/temp"});
  for (const name of ["Broker", "Temp", "Panel"]) {
    const text = b => createSession(b, name, {mode: "priv"}).exec("show running-config").output;
    const replay = engineBackend(spec()), s = createSession(replay, name, {mode: "config"});
    for (const line of text(backend).split("\n").filter(l => /^(mqtt|iot) /.test(l))) assert.doesNotMatch(s.exec(line).output, /^%/m, line);
    assert.equal(text(replay), text(backend), name);
  }
  set("Broker", "no mqtt rule 1", "no mqtt user ann", "no mqtt broker");
  assert.equal(backend.spec().nodes[2].services?.mqtt, undefined);
  assert.match(ask("Broker", "show mqtt"), /not an MQTT broker/);
});

test("checks look at a device's state, a topic's last message and what cannot be reached", () => {
  const source = spec();
  source.nodes[2].services.mqtt = {rules: [{topic: "home/motion/state", is: "=", value: "on", send: "on", to: "home/lamp/set"}]};
  const checks = [
    {type: "device", text: "lamp off at rest", device: "Lamp", state: "off"},
    {type: "device", text: "movement lights the lamp", device: "Lamp", state: "on", trigger: "Motion", event: "motion"},
    {type: "topic", text: "lamp reports on", device: "Broker", topic: "home/lamp/state", value: "on", trigger: "Motion", event: "motion"},
    {type: "topic", text: "temperature", device: "Broker", topic: "home/temp/state", value: "30"},
    {type: "connect", text: "PC cannot reach the PLC", from: "PC", to: "192.168.20.30", port: 502, reach: false},
    {type: "device", text: "wrong trigger", device: "Lamp", state: "on", trigger: "Temp", event: "motion"},
  ];
  const results = runPracticeChecks({...source, checks}, {});
  assert.deepEqual(results.map(r => r.status), ["done", "done", "done", "no", "no", "no"], JSON.stringify(results, null, 1));
  source.nodes[0].acl = {lists: {"100": [{action: "deny", protocol: "tcp", src: "any", dst: "host 192.168.20.30", dport: 502}, {action: "permit", protocol: "ip", src: "any", dst: "any"}]}, bind: {"GigabitEthernet0/1": {in: "100"}}};
  if (validateSpec(source).ok) assert.equal(runPracticeChecks({...source, checks: [checks[4]]}, {})[0].status, "done");
});

test("devices dropped because the users changed do not stay online: their last will goes out", () => {
  const {backend, ask, set} = lab();
  ask("PC", "wait 15");
  assert.match(ask("Broker", "show mqtt"), /home\/lamp\/status: online/);
  set("Broker", "mqtt user guard night-shift");   // the devices have no login, so they cannot come back
  ask("PC", "wait 30");
  const shown = ask("Broker", "show mqtt");
  assert.match(shown, /home\/lamp\/status: offline \(retained\)/);
  assert.match(shown, /home\/motion\/status: offline \(retained\)/);
  assert.equal(backend.state("Broker").mqtt.clients.length, 0);
});

test("a subscription too large for one message is refused with the reason", () => {
  const {ask} = lab();
  ask("PC", "wait 15");
  const topics = Array.from({length: 14}, (_, i) => `-t ${"level/".repeat(20)}${i}`).join(" ");
  assert.match(ask("PC", `mosquitto_sub -h 192.168.20.10 ${topics} -W 1`), /too many topics for one subscription/);
});

test("an operator panel with no PLC set says so", () => {
  const source = spec();
  delete source.nodes.find(n => n.name === "Panel").iot;
  const {ask} = lab(source);
  assert.match(ask("Panel", "show device"), /no PLC address is set/);
});

test("changing between cable and Wi-Fi moves the address, takes the cable out, keeps each port's MAC address and can be reversed", () => {
  const {backend, ask, set} = lab();
  const lamp = () => backend.spec().nodes.find(n => n.name === "Lamp");
  const cabled = () => backend.spec().links.some(l => l[0].startsWith("Lamp:"));
  const macs = () => JSON.stringify(backend.exportSpec().nodes.find(n => n.name === "Lamp").macs);
  ask("Lamp", "write memory");
  ask("Lamp", "configure terminal");
  assert.match(ask("Lamp", "wifi ssid Shop psk bright-porch-24"), /cable is taken out/);
  ask("Lamp", "end");
  assert.deepEqual(lamp().ifaces, {Wlan0: "192.168.20.21/24"});
  assert.equal(cabled(), false);
  assert.doesNotMatch(ask("Lamp", "show running-config"), /FastEthernet0/);
  assert.match(macs(), /FastEthernet0/);
  assert.match(macs(), /Wlan0/);
  assert.deepEqual(validateSpec(backend.exportSpec()).errors, []);
  const both = macs();
  set("Lamp", "no wifi radio");
  assert.deepEqual(lamp().ifaces, {FastEthernet0: "192.168.20.21/24"});
  assert.equal(lamp().wifi, undefined);
  assert.doesNotMatch(ask("Lamp", "show running-config"), /Wlan0|wifi/);
  assert.equal(macs(), both);
  set("Lamp", "wifi ssid Shop psk bright-porch-24");
  assert.equal(macs(), both);
});

test("no wifi ssid on a cabled device changes nothing", () => {
  const {backend, ask} = lab(), before = JSON.stringify(backend.exportSpec());
  ask("Lamp", "configure terminal");
  assert.doesNotMatch(ask("Lamp", "no wifi ssid"), /cable/);
  assert.equal(JSON.stringify(backend.exportSpec()), before);
});

test("starting again with a saved Wi-Fi setting takes out a cable added to the port since", () => {
  const source = spec();
  source.links = source.links.filter(l => l[0] !== "Lamp:FastEthernet0");
  Object.assign(source.nodes.find(n => n.name === "Lamp"), {ifaces: {Wlan0: "192.168.20.21/24"}, wifi: {ssid: "Shop"}});
  const {backend, ask, set} = lab(source);
  ask("Lamp", "write memory");
  set("Lamp", "no wifi radio");
  backend.spec().links.push(["Lamp:FastEthernet0", "SW:p3"]);
  backend.reload("Lamp");
  assert.equal(backend.spec().nodes.find(n => n.name === "Lamp").wifi.ssid, "Shop");
  assert.equal(backend.spec().links.some(l => l[0].startsWith("Lamp:")), false);
});
