import assert from "node:assert/strict";
import {loadSpec} from "../../engine/src/spec.js";
import {ping} from "../../engine/src/apps.js";
import {authenticateRadius, describeRadius, RADIUS_PORT} from "../../engine/src/radius.js";

let input = "";
for await (const chunk of process.stdin) input += chunk;
const {radius, vlan, cases} = JSON.parse(input);

const radiusNet = loadSpec(radius);
const radiusFrames = [];
const wlc = radiusNet.node("WLC");
radiusNet.taps.add((node, port, frame) => {
  const {src, dst} = frame;
  const direction = node.name === "WLC" ? "out" : "in";
  if (frame.type === "arp") {
    radiusFrames.push({direction, src, dst, arp: [frame.arp.op, frame.arp.spa, frame.arp.tpa]});
  } else {
    const ip = frame.ip, udp = ip.udp;
    radiusFrames.push({direction, src, dst, ip: [ip.src, ip.dst, udp.sport, udp.dport],
      wire: Buffer.from(udp.payload.radius, "latin1").toString("hex")});
  }
});
const transactions = [];
for (const [username, password, secret] of cases) {
  const start = radiusFrames.length;
  let status;
  authenticateRadius(wlc, {address: "10.66.0.2", secret}, {username, password}, result => { status = result; });
  radiusNet.run(radiusNet.time + 3.1);
  assert.ok(status);
  const frames = radiusFrames.slice(start);
  const request = frames.find(f => f.ip?.[3] === RADIUS_PORT);
  assert.equal(describeRadius(Buffer.from(request.wire, "hex").toString("latin1")).message, "Access-Request");
  transactions.push({status, request, frames});
}

const traffic = vlan.actions.map(({src, dst}) => {
  const network = loadSpec(vlan.engine);
  // Long enough for the access point and the controller to join and to check each other's ARP entry 5 s later (engine/src/neigh.js):
  // that exchange has no Linux side here (the Linux AP is a plain bridge), so it must be over before frames are counted.
  network.run(10);
  const stations = network.wireless.stations();
  assert.ok(stations.every(station => station.state === "associated"));
  const bssStation = new Map(stations.map(station => [station.bssid, station.node]));
  const counts = {};
  network.taps.add((node, iface, frame) => {
    let key;
    if (frame.type === "802.11") {
      // Count the bridged Ethernet payload represented by each data frame.
      if (!frame.payload) return;
      const station = node.name === "AP" ? bssStation.get(frame.src) : node.name;
      const ends = [`${station}:Wlan0`, `AP:${station}`];
      if (node.name === "AP") ends.reverse();
      key = ends.join(">");
    } else {
      const peer = node.ifaces[iface].peer;
      key = `${node.name}:${iface}>${peer.node.name}:${peer.name}`;
    }
    counts[key] = (counts[key] || 0) + 1;
  });
  const result = ping(network, src, dst, {timeout: 4});
  network.settle(1);
  return {ok: result.ok, frames: counts};
});
console.log(JSON.stringify({radius: transactions, vlan: traffic}));
