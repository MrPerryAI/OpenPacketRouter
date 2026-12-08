import test from "node:test";
import assert from "node:assert/strict";
import {Network} from "../src/network.js";
import {ftpAction} from "../src/ftp.js";
import {mailReceive, mailSend} from "../src/mail.js";
import {deviceTime, setDeviceClock} from "../src/device-clock.js";

const addresses = {src: "PC", dst: "192.0.2.2"};
function network(kind = "host", management) {
  return Network.fromSpec({
    nodes: [
      {name: "PC", kind, ifaces: {eth0: "192.0.2.1/24"}, management},
      {name: "S", kind: "server", ifaces: {eth0: "192.0.2.2/24"},
        services: {ftp: {users: {student: "class"}}, mail: {users: {"student@lab.test": "class"}}, ntp: 2},
        management: {clock: "2026-12-09T08:00:00Z"}},
    ],
    links: [["PC:eth0", "S:eth0", 125]],
  });
}

test("FTP opens separate data connections in both directions and transfers all bytes over loss", () => {
  const net = network();
  const opens = [];
  net.taps.add((node, iface, frame) => {
    const tcp = frame.ip?.tcp;
    if (tcp?.flags === "S" && tcp.dport !== 21) opens.push([node.name, tcp.sport]);
  });
  const file = {hex: "ef0080ff".repeat(1500)};
  for (const mode of ["active", "passive"]) {
    const base = {...addresses, mode, name: mode + ".bin", user: "student", password: "class"};
    assert.equal(ftpAction(net, {...base, operation: "put", file}).bytes, 6000);
    net.settle(1);
    const lost = {cable: "S:eth0", n: 1, seen: 0, done: false};
    // Drop on the established data channel after the transfer has been accepted.
    const arm = (node, iface, frame) => {
      if (node.name === "S" && frame.ip?.tcp?.data?.startsWith("150 ")) net.dropOnce = [lost];
    };
    net.taps.add(arm);
    assert.deepEqual(ftpAction(net, {...base, operation: "get"}).file, file);
    assert.equal(lost.done, true);
    net.taps.delete(arm);
    net.settle(1);
  }
  assert.ok(opens.some(([node, port]) => node === "S" && port === 20));
  assert.ok(opens.some(([node]) => node === "PC"));
});

test("SMTP dot transparency and POP3 authentication work across segmented messages", () => {
  const net = network(), user = "student@lab.test";
  const body = ".\n" + "é".repeat(2000) + "\n..end";
  assert.deepEqual(mailSend(net, {...addresses, from: "sender@lab.test", to: user, subject: "Worksheet", body}), {ok: true});
  assert.equal(mailReceive(net, {...addresses, user, password: "wrong"}).ok, false);
  assert.deepEqual(mailReceive(net, {...addresses, user, password: "class"}), {
    ok: true, messages: [{from: "sender@lab.test", subject: "Worksheet", body}],
  });
});

test("NTP steps the device clock, and the clock keeps time after a missed poll", () => {
  const net = network("router", {ntp: {servers: [addresses.dst]}});
  const client = net.node("PC"), server = net.node("S");
  net.run(6);
  assert.equal(client.ntpClient.synced, addresses.dst);
  assert.equal(deviceTime(client), deviceTime(server) + 125, "the first request includes ARP delay");
  setDeviceClock(client, "2026-12-09T01:00:00Z");
  assert.equal(deviceTime(client), Date.parse("2026-12-09T01:00:00Z"));
  net.run(70);
  assert.equal(deviceTime(client), deviceTime(server));
  net.setLink("PC:eth0", false);
  net.run(137);
  assert.equal(client.ntpClient.synced, null);
  assert.equal(deviceTime(client), deviceTime(server));
});
