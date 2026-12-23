// Runs the scenario of run_mqtt.py (JSON on stdin) in the engine and prints, per step, what each client saw and the
// MQTT packets of each of its connections.
import fs from "node:fs";
import {Network} from "../../engine/src/network.js";
import {MqttClient} from "../../engine/src/mqtt.js";

const BROKER = "192.0.2.20";
const {users, steps} = JSON.parse(fs.readFileSync(0, "utf8"));
const net = Network.fromSpec({version: 1, nodes: [
  {name: "PC", kind: "host", ifaces: {eth0: "192.0.2.10/24"}},
  {name: "BROKER", kind: "server", ifaces: {eth0: `${BROKER}/24`}, services: {mqtt: {users}}},
], links: [["PC:eth0", "BROKER:eth0"]]});

const hex = bytes => bytes.map(b => b.toString(16).padStart(2, "0")).join("");
let wire = new Map();   // client port -> {up, down}
net.taps.add((node, port, frame) => {
  const ip = frame.ip, tcp = ip?.tcp;
  if (!Array.isArray(tcp?.data) || !tcp.data.length) return;
  const up = tcp.dport === 1883, key = up ? tcp.sport : tcp.dport;
  if (!wire.has(key)) wire.set(key, {up: [], down: []});
  wire.get(key)[up ? "up" : "down"].push(hex(tcp.data));
});

const PC = net.node("PC");
const pause = seconds => net.run(net.time + seconds);

/** A client as `mosquitto_sub` or `mosquitto_pub` behaves. */
function start(c) {
  const seen = {messages: [], refused: null};
  let subscribed = false;
  const client = new MqttClient(PC, {host: BROKER, clientId: c.id, keepalive: c.keepalive ?? 60,
    ...(c.user !== undefined ? {username: c.user, password: c.password} : {}), ...(c.will ? {will: c.will} : {}), on: {
      connected: () => {
        if (c.topics) return client.subscribe(c.topics.map(filter => ({filter, qos: c.qos ?? 0})));
        client.publish(c.topic, c.message, {qos: c.qos ?? 0, retain: !!c.retain});
        if (!c.qos) client.disconnect();
      },
      subscribed: () => { subscribed = true; },
      acked: () => client.disconnect(),
      message: (topic, payload, p) => {
        if (client.over) return;
        seen.messages.push([topic, payload, p.retain ? 1 : 0]);
        if (c.count && seen.messages.length >= c.count) client.disconnect();
      },
      closed: reason => { seen.refused = /not authorized/.test(reason) ? "not authorised" : reason; },
    }});
  client.open();
  return {client, seen};
}

const out = [];
for (const step of steps) {
  wire = new Map();
  let result;
  if (step.kind === "pub" || step.kind === "sub") {
    const run = start(step.client);
    pause(step.kind === "sub" ? step.client.wait : 1);
    if (step.kind === "sub") run.client.disconnect();
    pause(1);
    result = [run.seen];
  } else {   // a listener, then other clients while it listens
    const listener = start(step.listener);
    pause(1);
    const others = step.clients.map(c => { const run = start(c); pause(1); return run; });
    if (step.kill !== undefined) {   // the process dies: its connection closes with no DISCONNECT
      const victim = others[step.kill].client;
      victim.over = true;
      (await import("../../engine/src/tcp.js")).tcpClose(victim.conn);
      pause(1);
    }
    listener.client.disconnect();
    pause(1);
    result = [listener.seen, ...others.map(o => o.seen)];
  }
  out.push({name: step.name, clients: result, connections: [...wire.values()]});
}
console.log(JSON.stringify(out));
