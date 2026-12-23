// For run_modbus.py. Reads {tables, requests, commands} on stdin and prints what the engine's PLC answers to each raw
// request frame, and the request and answer frames of each client command.
import fs from "node:fs";
import {Network} from "../../engine/src/network.js";
import {modbusAction, parseAdu, adu, respondPdu} from "../../engine/src/modbus.js";

const {tables, requests, commands} = JSON.parse(fs.readFileSync(0, "utf8"));
const hex = bytes => bytes.map(b => b.toString(16).padStart(2, "0")).join("");
const net = () => {
  const n = Network.fromSpec({version: 1, nodes: [
    {name: "PC", kind: "host", ifaces: {eth0: "192.0.2.10/24"}},
    {name: "PLC", kind: "host", model: "IOT-PLC", ifaces: {FastEthernet0: "192.0.2.20/24"}},
  ], links: [["PC:eth0", "PLC:FastEthernet0"]]});
  Object.assign(n.node("PLC").thing.state, structuredClone(tables));
  return n;
};

// Raw frames go to the same function the PLC's port 502 calls, one table set for the whole list, as on a real device.
const state = structuredClone(tables);
const answers = requests.map(request => {
  const m = parseAdu([...Buffer.from(request, "hex")]);
  return hex(adu(m.tid, m.unit, respondPdu(state, m.pdu)));
});

// The engine's own client over its TCP, a new network for each command so that transaction numbers start again.
const sessions = commands.map(command => {
  const n = net(), frames = {up: [], down: []};
  n.taps.add((node, port, frame) => {
    const tcp = frame.ip?.tcp;
    if (Array.isArray(tcp?.data) && tcp.data.length) frames[tcp.dport === 502 ? "up" : "down"].push(hex(tcp.data));
  });
  n.run(1);
  const result = modbusAction(n, {src: "PC", dst: "192.0.2.20", ...command});
  return {...frames, ok: result.ok, values: result.values ?? null, exception: result.exception ?? null};
});
console.log(JSON.stringify({answers, state, sessions}));
