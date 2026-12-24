// Print the MAC address the engine gives every interface of a spec: {"A:eth0": "02:00:00:00:00:01", ...}.
//   node tools/macs.mjs spec.json
// validate/ipv6 sets the same addresses on the Linux interfaces, so addresses built from a MAC (SLAAC, link-local) are the same on both sides.
import fs from "node:fs";
import {loadSpec} from "../src/spec.js";

const net = loadSpec(JSON.parse(fs.readFileSync(process.argv[2], "utf8")));
const out = {};
for (const n of net.nodes.values()) for (const i of Object.values(n.ifaces)) out[`${n.name}:${i.name}`] = i.mac;
for (const n of net.nodes.values()) if (n.l3mac) out[`${n.name}:br0`] = n.l3mac;   // a Layer 3 switch's VLAN interfaces use the bridge's own address
process.stdout.write(JSON.stringify(out));
