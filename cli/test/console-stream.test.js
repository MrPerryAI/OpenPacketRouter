// Simulation mode: a console ping or traceroute does not block. The host (Studio) puts each echo request on a paused network (backend.streaming / backend.stream);
// the console prints a line when that probe's answer or timeout arrives and the summary when the last one is done. Without those hooks (the terminal
// program, Realtime) the commands run to completion exactly as before.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {startPdu} from "../../engine/src/pdu.js";
import {ROOT} from "./helpers.js";

const spec = p => JSON.parse(fs.readFileSync(path.join(ROOT, p), "utf8"));

/** A backend whose network is paused: probes are paused PDUs and nothing moves unless the test steps the network. */
function paused(file, {on = true, cancelled = []} = {}) {
  const b = engineBackend(spec(file));
  const net = b.network(); net._start(); net.run(net.time + 20);
  const sent = [];
  const host = engineBackend({spec: () => b.spec(), network: () => net, streaming: () => on, stream: (action, onEnd) => { sent.push(action); const h = startPdu(net, action, onEnd); if (h.error) throw new Error(h.error); return {cancel: () => { cancelled.push(action); h.cancel(); }}; }});
  return {host, net, sent};
}
const step = (net, n = 1000) => { for (let i = 0; i < n; i++) if (net.stepEvent() === null) break; };
const session = (host, dev) => { const s = createSession(host, dev), lines = []; s.onMessage(m => lines.push(m.text)); return {s, lines}; };

test("ping in Simulation mode returns at once; the replies are printed as the network is stepped, then the summary", () => {
  const {host, net, sent} = paused("examples/intervlan-roas/spec.json");
  const {s, lines} = session(host, "A");
  const t0 = net.time, r = s.exec("ping 10.0.20.12 repeat 2");
  assert.equal(r.output, ""); assert.equal(r.changed, "actions");
  assert.equal(net.time, t0, "the network did not move: the command did not block");
  assert.match(lines[0], /^Sending 2 ICMP echo requests to 10\.0\.20\.12/);
  assert.equal(sent.length, 1, "the first request is on the network, the second waits for its answer");
  assert.equal(lines.length, 1, "no answer yet");
  step(net, 40);
  const replies = lines.filter(l => /^Reply from 10\.0\.20\.12: time /.test(l));
  assert.equal(replies.length, 2);
  assert.equal(lines.at(-1), "ping 10.0.20.12: 2 sent, 2 answered (100% success)");
  assert.equal(sent.length, 2);
});

test("a ping that gets no answer says so when its timeout passes", () => {
  const {host, net} = paused("examples/intervlan-roas/spec.json");
  const {s, lines} = session(host, "A");
  s.exec("ping 10.0.20.250");
  step(net, 400);
  assert.match(lines.find(l => /^No answer|says:/.test(l)) || "", /No answer \(timeout\)|says:/);
  assert.equal(lines.at(-1), "ping 10.0.20.250: 4 sent, 0 answered (0% success)");
});

test("traceroute in Simulation mode: one hop line per answer, then the verdict", () => {
  const {host, net} = paused("examples/intervlan-roas/spec.json");
  const {s, lines} = session(host, "A");
  const r = s.exec("traceroute 10.0.20.12");
  assert.equal(r.output, "");
  assert.match(lines[0], /^Route to 10\.0\.20\.12/);
  step(net, 400);
  assert.ok(lines.some(l => /^\s+1  10\.0\.10\.1$/.test(l)), lines.join("\n"));
  assert.equal(lines.at(-1), "Destination 10.0.20.12 reached.");
});

test("a pipe, a host name, or a host that does not stream keeps the blocking behaviour", () => {
  const {host} = paused("examples/intervlan-roas/spec.json");
  const {s, lines} = session(host, "A");
  assert.match(s.exec("ping 10.0.20.12 | json").json ? "json" : "", /json/);
  assert.equal(lines.length, 0, "a ping with a pipe printed nothing on its own");
  const off = paused("examples/intervlan-roas/spec.json", {on: false}), o = session(off.host, "A");
  assert.match(o.s.exec("ping 10.0.20.12").output, /^Reply from 10\.0\.20\.12/);
  const plain = createSession(engineBackend(spec("examples/intervlan-roas/spec.json")), "A");
  assert.match(plain.exec("ping 10.0.20.12").output, /^Reply from 10\.0\.20\.12/);
});

test("a running ping holds the console: typed lines are not run; Ctrl-Shift-6 (abort) prints a partial summary and returns the prompt", () => {
  const {host, net, sent} = paused("examples/intervlan-roas/spec.json");
  const {s, lines} = session(host, "A");
  let idle = 0; s.onIdle(() => idle++);
  s.exec("ping 10.0.20.12 repeat 5");
  assert.equal(s.busy, true);
  const hist = s.exec("show clock");
  assert.deepEqual([hist.output, hist.busy], ["", true], "the line was not taken");
  assert.ok(!lines.some(l => /^\d{4}-/.test(l)), "show clock did not run");
  step(net, 14);   // part of the way through
  const before = lines.length, sentBefore = sent.length;
  assert.equal(s.abort(), true);
  assert.equal(s.busy, false); assert.equal(idle, 1);
  assert.match(lines.at(-1), /^ping 10\.0\.20\.12: stopped by Ctrl-Shift-6 .* of 5 sent, \d+ answered/);
  step(net, 400);
  assert.equal(sent.length, sentBefore, "no more probes after the abort");
  assert.equal(lines.length, before + 1, "a late answer is dropped, nothing else is printed");
  assert.equal(s.abort(), false, "nothing to abort now");
  assert.match(s.exec("show clock").output, /^\d{4}-/, "the prompt is usable again");
});

test("a ping that finishes by itself releases the console, and so does an aborted traceroute", () => {
  const {host, net} = paused("examples/intervlan-roas/spec.json");
  const {s, lines} = session(host, "A");
  s.exec("ping 10.0.20.12"); assert.equal(s.busy, true);
  step(net, 400); assert.equal(s.busy, false);
  s.exec("traceroute 10.0.20.12"); assert.equal(s.busy, true);
  s.abort();
  assert.match(lines.at(-1), /^Route to 10\.0\.20\.12: stopped by Ctrl-Shift-6 after 0 hops/);
  assert.equal(s.busy, false);
});

test("closing the session while a ping runs releases it", () => {
  const {host} = paused("examples/intervlan-roas/spec.json");
  const {s} = session(host, "A");
  s.exec("ping 10.0.20.12"); s.close(); assert.equal(s.busy, false);
});

test("abort cancels the probe in flight (the host drops its action), not the ones that already finished, and a cancelled probe's answer is never reported", () => {
  const cancelled = [], {host, net, sent} = paused("examples/intervlan-roas/spec.json", {cancelled});
  const {s, lines} = session(host, "A");
  s.exec("ping 10.0.20.12 repeat 3");
  step(net, 400);   // all three answered on their own: nothing is left to cancel
  assert.equal(s.busy, false); assert.equal(cancelled.length, 0);
  s.exec("ping 10.0.20.12 repeat 5"); const n = sent.length;
  step(net, 14);
  assert.equal(s.abort(), true);
  assert.equal(cancelled.length, 1, "exactly the request in flight");
  assert.equal(cancelled[0], sent.at(-1));
  assert.ok(sent.length > n - 1);
  const printed = lines.length; step(net, 400);
  assert.equal(lines.length, printed, "its late answer is not printed");
  s.exec("traceroute 10.0.20.12"); step(net, 6); s.abort();
  assert.equal(cancelled.length, 2, "an aborted traceroute cancels its probe in flight too");
  assert.equal(cancelled[1].ttl, sent.at(-1).ttl);
});

test("traceroute to a link-local address with several links says to add source, in Simulation mode too", () => {
  const b = engineBackend({nodes: [{name: "A", kind: "router"}, {name: "B", kind: "router"}, {name: "C", kind: "router"}], links: [["A:eth0", "B:eth0"], ["A:eth1", "C:eth0"]]});
  for (const [dev, ports] of [["A", ["eth0", "eth1"]], ["B", ["eth0"]], ["C", ["eth0"]]]) {
    const c = createSession(b, dev, {mode: "config"});
    for (const l of ports.flatMap(p => ["interface " + p, "ipv6 enable"])) assert.equal(c.exec(l).output, "", l);
  }
  const net = b.network(); net._start(); net.run(net.time + 5);
  const host = engineBackend({spec: () => b.spec(), network: () => net, streaming: () => true, stream: (action, onEnd) => { const h = startPdu(net, action, onEnd); if (h.error) throw new Error(h.error); return {cancel: () => h.cancel()}; }});
  const {s, lines} = session(host, "A");
  s.exec("enable");
  s.exec("traceroute fe80::1");
  assert.deepEqual(lines.slice(1), ["No answer (add source INTERFACE to say which link)"]);
});
