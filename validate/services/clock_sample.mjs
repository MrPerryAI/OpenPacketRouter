// Capture a single exchange with deterministic clocks for the NTPsec offset check.
import {Network} from "../../engine/src/network.js";
import {deviceOffset, deviceTime, NTP_EPOCH} from "../../engine/src/device-clock.js";

const net = Network.fromSpec({
  nodes: [
    {name: "SITE", kind: "router", ifaces: {eth0: "192.0.2.1/24"},
      management: {clock: "2026-12-09T08:00:00Z", ntp: {servers: ["192.0.2.2"]}}},
    {name: "TIME", kind: "server", ifaces: {eth0: "192.0.2.2/24"}, services: {ntp: 2},
      management: {clock: "2026-12-09T09:30:00Z"}},
  ],
  links: [["SITE:eth0", "TIME:eth0", 125]],
});
const site = net.node("SITE"), initial = deviceOffset(site);
let reply;
net.taps.add((node, iface, frame) => {
  const ntp = frame.ip?.udp?.payload?.ntp;
  if (ntp?.mode === 4) reply = ntp;
});
net.run(10, () => site.ntpClient?.synced);
if (!site.ntpClient?.synced || !reply) throw new Error("No usable time reply");
process.stdout.write(JSON.stringify({
  t1: reply.orig,
  t2: reply.rx,
  t3: reply.tx,
  t4: initial / 1000 + net.time + NTP_EPOCH,
  adjustment: (deviceOffset(site) - initial) / 1000,
  clock: deviceTime(site),
}));
