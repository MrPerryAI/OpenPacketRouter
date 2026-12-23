// The engine's side of the PPPoE comparison: the frames between a client router and a server router, and what came of them.
//   node validate/pppoe/engine_side.mjs chap|pap SECRET
//   node validate/pppoe/engine_side.mjs response ID SECRET CHALLENGE_HEX
import {loadSpec, ACTIONS} from "../../engine/src/spec.js";
import {md5Response} from "../../engine/src/eap.js";

const [mode, ...rest] = process.argv.slice(2);
if (mode === "response") {
  const [id, secret, challenge] = rest;
  console.log(md5Response(+id, secret, challenge));
  process.exit(0);
}
const net = loadSpec({version: 1, nodes: [
  {name: "CL", kind: "router", model: "R2", ifaces: {"GigabitEthernet0/0": null, Dialer1: "negotiated"}, pppoeClient: {"GigabitEthernet0/0": 1},
    dialers: {Dialer1: {pool: 1, ppp: true, ...(mode === "chap" ? {chap: {hostname: "home", password: rest[0]}} : {pap: {username: "home", password: rest[0]}})}}},
  {name: "SV", kind: "router", model: "R2", ifaces: {}, pppoeServer: {"GigabitEthernet0/0": {address: "203.0.113.1", pool: ["203.0.113.10", "203.0.113.20"], auth: mode, users: {home: "secret"}}}}],
  links: [["CL:GigabitEthernet0/0", "SV:GigabitEthernet0/0"]]});
const frames = [];
net.taps.add((node, ifname, f) => {
  if (f.type === "pppoed") frames.push({from: node.name, name: f.pppoe.code});
  else if (f.type === "pppoes" && f.ppp) frames.push({from: node.name, name: `${f.ppp.protocol.toUpperCase()} ${f.ppp.code}`});
});
net.run(3);
const session = net.node("CL").pppoe.describe()[0];
const ping = size => ACTIONS.ping.run(net, {do: "ping", src: "CL", dst: "203.0.113.1", size, df: true}).ok;
console.log(JSON.stringify({frames, up: session.state === "up", address: session.address, mtu: session.mtu,
  fits: session.state === "up" ? ping(1464) : false, over: session.state === "up" ? ping(1465) : false}));
