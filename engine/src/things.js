// The small devices (models.js, the IOT- models): hosts with one job each. Real behaviour first: they are ordinary IP
// devices with an address, a gateway and, when wireless, a station like any other (wireless.js).
//
// A lamp, door lock, motion sensor, temperature sensor and camera speak MQTT to a broker (mqtt.js). Spec, on the host:
//   iot: {broker: "192.168.20.10", username?, password?, topic?: "home/lamp1"}
// The topic is home/<name in small letters> when none is given. A device publishes its state (retained) on <topic>/state,
// "online" on <topic>/status with the last will "offline", and a lamp, lock or camera listens on <topic>/set.
// A PLC answers Modbus TCP (modbus.js) for four inputs, four outputs (coils) and four holding registers, numbered from 0.
// An operator panel (HMI) has iot: {plc: address}; it reads the PLC every few seconds and can write an output or register.
//
// What a device is doing (on, locked, motion, degrees) belongs to the running network, not to the saved project. As with the
// real things, a lock stays as it was through a loss of power, and a PLC keeps its holding registers.

import {LastingClient, validTopic} from "./mqtt.js";
import {serveModbus, ModbusClient} from "./modbus.js";

export const POINTS = 4;                // inputs, outputs and registers of the PLC
export const POLL_SECONDS = 5;
export const MOTION_SECONDS = 10;
export const DEVICES = {
  "IOT-LAMP": {type: "lamp", title: "Smart lamp", mqtt: true, commands: ["on", "off", "toggle"]},
  "IOT-LOCK": {type: "lock", title: "Door lock", mqtt: true, commands: ["lock", "unlock", "locked", "unlocked"]},
  "IOT-MOTION": {type: "motion", title: "Motion sensor", mqtt: true, commands: []},
  "IOT-TEMP": {type: "temperature", title: "Temperature sensor", mqtt: true, commands: []},
  "IOT-CAMERA": {type: "camera", title: "Camera", mqtt: true, commands: ["on", "off", "toggle"]},
  "IOT-PLC": {type: "plc", title: "PLC", commands: []},
  "IOT-HMI": {type: "hmi", title: "Operator panel", commands: []},
};
export const isThing = node => !!DEVICES[node?.model];
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

/** What the project may hold in `iot`: [[key, message]] for spec.js. */
export function iotProblems(n) {
  const device = DEVICES[n.model], iot = n.iot;
  if (iot === undefined) return [];
  if (!device) return [["", "only the lamp, lock, sensors, camera, PLC and operator panel have these settings"]];
  if (iot === null || typeof iot !== "object" || Array.isArray(iot)) return [["", "the device settings must be a list of names and values"]];
  const allowed = device.mqtt ? ["broker", "username", "password", "topic"] : device.type === "hmi" ? ["plc"] : [];
  const out = [];
  for (const [key, value] of Object.entries(iot)) {
    if (!allowed.includes(key)) out.push([key, `this device has no "${key}" setting`]);
    else if (key === "broker" || key === "plc") { if (!(typeof value === "string" && IPV4.test(value))) out.push([key, "enter an IPv4 address"]); }
    else if (key === "topic") { if (!validTopic(value) || value.endsWith("/")) out.push([key, "a topic has no spaces, + or #, and does not end with /"]); }
    else if (!(typeof value === "string" && /^[!-~]{1,64}$/.test(value))) out.push([key, "one word of up to 64 characters"]);
  }
  if (iot.password !== undefined && iot.username === undefined) out.push(["password", "a password needs a user name"]);
  return out;
}

export const defaultTopic = name => `home/${String(name).toLowerCase().replace(/[^a-z0-9_-]+/g, "-")}`;

const START = {lamp: () => ({on: false}), lock: () => ({locked: true}), motion: () => ({motion: false}), temperature: () => ({temperature: 21}), camera: () => ({recording: false}),
  plc: () => ({inputs: Array(POINTS).fill(false), coils: Array(POINTS).fill(false), registers: Array(POINTS).fill(0)}), hmi: () => ({inputs: null, coils: null, registers: null, problem: "not read yet"})};

export class Thing {
  constructor(node, model, config, name) {
    this.node = node; this.name = name; this.model = model;
    this.type = DEVICES[model].type; this.title = DEVICES[model].title;
    this.config = config || {};
    this.topic = this.config.topic ?? defaultTopic(name);
    this.state = START[this.type]();
    this.client = null; this.master = null;
    if (this.type === "hmi" && !this.config.plc) this.state.problem = "no PLC address is set";
    if (this.type === "plc") serveModbus(node, () => this.state);
  }
  get net() { return this.node.net; }
  set net(_) {}
  /** What a device keeps when its settings change (all of it) or it loses power (`powerLost`: what real hardware keeps). */
  keep(old, powerLost) {
    if (!old || old.type !== this.type) return;
    const from = old.state;
    if (this.type === "hmi" && !this.config.plc) return;   // it shows nothing of a PLC it no longer asks
    if (!powerLost) Object.assign(this.state, structuredClone(from));
    else if (this.type === "lock") this.state.locked = from.locked;
    else if (this.type === "temperature") this.state.temperature = from.temperature;
    else if (this.type === "plc") { this.state.inputs = [...from.inputs]; this.state.registers = [...from.registers]; }
    if (this.type === "motion") this.state.motion = false;
  }
  start() {
    if (this.type === "hmi" && this.config.plc) return this.poll();
    if (!DEVICES[this.model].mqtt || !this.config.broker) return;
    const {broker: host, username, password} = this.config;
    this.client = new LastingClient(this.node, {host, clientId: this.name, ...(username !== undefined ? {username, password: password ?? ""} : {}),
      will: {topic: `${this.topic}/status`, payload: "offline", qos: 1, retain: true},
      on: {
        connected: client => {
          client.publish(`${this.topic}/status`, "online", {qos: 1, retain: true});
          if (DEVICES[this.model].commands.length) client.subscribe([{filter: `${this.topic}/set`, qos: 1}]);
          this.report(true);
        },
        message: (topic, payload) => { if (topic === `${this.topic}/set`) this.command(payload.trim().toLowerCase()); },
      }});
    this.client.start();
  }
  /** The state in one word, as the device publishes it. */
  value() {
    const s = this.state;
    if (this.type === "lamp") return s.on ? "on" : "off";
    if (this.type === "lock") return s.locked ? "locked" : "unlocked";
    if (this.type === "motion") return s.motion ? "on" : "off";
    if (this.type === "temperature") return String(s.temperature);
    if (this.type === "camera") return s.recording ? "on" : "off";
    return null;
  }
  report(always = false) {
    const value = this.value();
    if (value === null || (!always && value === this.published) || !this.client?.connected) return;
    this.published = value;
    this.client.client.publish(`${this.topic}/state`, value, {qos: 1, retain: true});
  }
  /** A command: a message on <topic>/set, or the switch or knob on the device itself. */
  command(word) {
    if (!DEVICES[this.model].commands.includes(word)) return false;
    const s = this.state;
    if (this.type === "lock") s.locked = word === "lock" || word === "locked";
    else {
      const key = this.type === "lamp" ? "on" : "recording";
      s[key] = word === "toggle" ? !s[key] : word === "on";
    }
    this.node.log("device", `${this.title}: ${this.value()}`);
    this.report();
    return true;
  }
  /** Something happens to the device in the room: {motion}, {temperature} or {input, value}. "" or what is wrong. */
  sense(event) {
    const s = this.state;
    if (event.motion !== undefined && this.type === "motion") {
      s.motion = !!event.motion;
      const turn = this.turn = (this.turn || 0) + 1;
      if (s.motion) this.net._after(MOTION_SECONDS, () => { if (turn === this.turn && !this.node.retired) { s.motion = false; this.report(); } }, true);
    } else if (event.temperature !== undefined && this.type === "temperature") {
      const t = Number(event.temperature);
      if (!(t >= -40 && t <= 125)) return "The sensor reads from -40 to 125 degrees.";
      s.temperature = Math.round(t * 10) / 10;
    } else if (event.input !== undefined && this.type === "plc") {
      if (!(Number.isInteger(event.input) && event.input >= 0 && event.input < POINTS)) return `The PLC has inputs 0 to ${POINTS - 1}.`;
      s.inputs[event.input] = !!event.value;
    } else return `${this.title}: it cannot sense that.`;
    this.report();
    return "";
  }
  // ---- the operator panel
  plcClient() { return this.master ||= new ModbusClient(this.node, this.config.plc); }
  read() {
    const client = this.plcClient(), s = this.state;
    for (const [fc, key] of [[2, "inputs"], [1, "coils"], [3, "registers"]]) client.request({fc, address: 0, count: POINTS}, r => {
      s.problem = r.ok ? "" : r.error;
      s[key] = r.ok ? r.values : null;
    });
  }
  poll() {
    if (this.node.retired) return;
    this.read();
    this.net._after(POLL_SECONDS, () => this.poll(), true);
  }
  status() {
    return {model: this.model, type: this.type, title: this.title, ...structuredClone(this.state), ...(this.value() !== null ? {value: this.value()} : {}),
      ...(DEVICES[this.model].mqtt ? {topic: this.topic, broker: this.config.broker ?? null, connected: !!this.client?.connected,
        problem: !this.config.broker ? "no broker set" : this.client?.connected ? "" : this.client?.problem || "not connected yet"} : {}),
      ...(this.type === "hmi" ? {plc: this.config.plc ?? null} : {})};
  }
}

/** {do: "device", src, command?: "on" | "off" | "toggle" | "lock" | "unlock", motion?, temperature?, input?, value?, write?: {table, address, value}} */
export function deviceAction(net, a) {
  const node = net.node(a.src), thing = node.thing;
  if (!thing) return {ok: false, error: node.unpowered ? "the device has no power" : "that is not one of these devices"};
  if (a.command !== undefined) {
    if (!thing.command(a.command)) return {ok: false, error: `${thing.title} has no "${a.command}" command`};
  } else if (a.write) {
    const {table, address, value} = a.write;
    if (thing.type !== "hmi" || !thing.config.plc) return {ok: false, error: "only an operator panel with a PLC address writes to a PLC"};
    if (!["coils", "registers"].includes(table) || !(address >= 0 && address < POINTS)) return {ok: false, error: `the PLC has outputs and registers 0 to ${POINTS - 1}`};
    if (!(Number.isInteger(value) && value >= 0 && value <= 0xffff)) return {ok: false, error: "enter a whole number from 0 to 65535"};
    let result = null;
    thing.plcClient().request({fc: table === "coils" ? 5 : 6, address, values: [value]}, r => { result = r; });
    if (!result) net.waitFor(net.time + 4, () => result);
    if (!result?.ok) return result ?? {ok: false, error: "no answer from the device"};
    thing.read();
  } else if (a.motion !== undefined || a.temperature !== undefined || a.input !== undefined) {
    const problem = thing.sense(a);
    if (problem) return {ok: false, error: problem};
  }
  net.run(net.time + 0.5);
  return {ok: true, ...thing.status()};
}
