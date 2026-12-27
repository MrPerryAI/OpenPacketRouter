import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {tcpConnect, tcpWrite} from "../../engine/src/tcp.js";

test("show tcp brief and netstat give send limits only after ten segments", () => {
  const backend = engineBackend({version: 1, nodes: [
    {name: "C", kind: "host", ifaces: {eth0: "192.0.2.1/24"}},
    {name: "S", kind: "server", ifaces: {eth0: "192.0.2.2/24"}, services: {tcp: {9: "discard"}}}
  ], links: [["C:eth0", "S:eth0", 20]]});
  const session = createSession(backend, "C"), net = backend.network();
  const conn = tcpConnect(net.node("C"), "192.0.2.2", 9, () => {});
  net.run(0.5);
  tcpWrite(conn, 101360);
  const show = command => session.exec(command).output;
  assert.match(show("show tcp brief"), /ESTABLISHED/);
  assert.doesNotMatch(show("netstat"), /Congestion/);
  net.run(0.55);
  for (const cmd of ["show tcp brief", "netstat"]) assert.match(show(cmd), /Congestion window 20 segments, slow-start threshold not set/);
});
