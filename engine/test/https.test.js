// HTTPS on a server: a simplified TLS 1.2 exchange on TCP 443 whose page text never appears on the wire.
import test from "node:test";
import assert from "node:assert/strict";
import {Network} from "../src/network.js";
import {tcpAction} from "../src/tcp.js";
import {startPdu} from "../src/pdu.js";
import {validateSpec} from "../src/spec.js";
import {tlsRecords} from "../src/tls.js";

const PAGE = "<h1>Grades</h1> The secret word is pomegranate. Café.";
const spec = (services = {tcp: {80: "http", 443: "https"}, http: {"/": PAGE}}, router = {}) => ({
  version: 1,
  nodes: [
    {name: "PC", kind: "host", ifaces: {eth0: "10.0.1.10/24"}, gw: "10.0.1.1", nameServer: "10.0.2.10"},
    {name: "R", kind: "router", ifaces: {eth0: "10.0.1.1/24", eth1: "10.0.2.1/24"}, ...router},
    {name: "S", kind: "server", ifaces: {eth0: "10.0.2.10/24"}, gw: "10.0.2.1", services: {dns: {"www.school.lan": "10.0.2.10"}, ...services}},
  ],
  links: [["PC:eth0", "R:eth0"], ["R:eth1", "S:eth0"]],
});
const get = (net, more = {}) => tcpAction(net, {src: "PC", dst: "10.0.2.10", port: 443, http: "/", tls: true, body: true, ...more});
function watch(net) {
  const seen = [];
  (net.taps ||= new Set()).add((node, iface, f) => { if (node.name === "PC" && f.ip?.proto === "tcp" && f.ip.tcp.data !== undefined) seen.push({dir: "out", data: f.ip.tcp.data}); });
  net.taps.add((node, iface, f) => { if (node.name === "R" && iface === "eth0" && f.ip?.proto === "tcp" && f.ip.tcp.data !== undefined) seen.push({dir: "in", data: f.ip.tcp.data}); });
  return seen;
}

test("the page arrives over TLS and no frame carries its text or the request", () => {
  const net = Network.fromSpec(spec()), seen = watch(net);
  const r = get(net, {dst: "www.school.lan"});
  assert.equal(r.ok, true, r.error);
  assert.equal(r.status, 200);
  assert.equal(r.body, PAGE);
  assert.equal(r.certificate, "S");
  const wire = seen.map(s => s.data).join("");
  for (const word of ["pomegranate", "Grades", "GET /", "HTTP/1.0", "200 OK"]) assert.ok(!wire.includes(word), word);
  const messages = seen.flatMap(s => tlsRecords(s.data).flatMap(x => x.type === "handshake" ? x.messages.map(m => `${s.dir} ${m.message}`) : [`${s.dir} ${x.type}`]));
  assert.deepEqual(messages, ["out Client Hello", "in Server Hello", "in Certificate", "in Server Hello Done",
    "out Client Key Exchange", "out Change Cipher Spec", "out Finished", "in Change Cipher Spec", "in Finished", "out Application Data", "in Application Data"]);
  const hello = tlsRecords(seen[0].data)[0].messages[0];
  assert.equal(hello.serverName, "www.school.lan", "the name asked for travels in the clear");
  assert.equal(tlsRecords(seen[1].data)[0].messages[1].certificate, "S");
});

test("plain HTTP on the same server still shows the page on the wire", () => {
  const net = Network.fromSpec(spec()), seen = watch(net);
  assert.equal(tcpAction(net, {src: "PC", dst: "10.0.2.10", port: 80, http: "/", body: true}).status, 200);
  assert.ok(seen.some(s => s.data.includes("pomegranate")));
});

test("the certificate name can be set, and a long page arrives whole", () => {
  const long = "0123456789é\n".repeat(3000);
  const net = Network.fromSpec(spec({tcp: {443: "https"}, http: {"/": long}, certificate: "www.school.lan"}));
  const r = get(net);
  assert.equal(r.body, long);
  assert.equal(r.certificate, "www.school.lan");
  const missing = tcpAction(net, {src: "PC", dst: "10.0.2.10", port: 443, http: "/no", tls: true, body: true});
  assert.equal(missing.status, 404);
});

test("off means refused; the wrong kind of port fails in words, not by timing out", () => {
  const off = Network.fromSpec(spec({tcp: {80: "http"}, http: {"/": PAGE}}));
  assert.equal(get(off).error, "refused");
  assert.match(get(off, {port: 80}).error, /does not speak TLS/);
  const only = Network.fromSpec(spec({tcp: {443: "https"}, http: {"/": PAGE}}));
  const plain = tcpAction(only, {src: "PC", dst: "10.0.2.10", port: 443, http: "/", body: true});
  assert.equal(plain.status, 400);
  const echo = Network.fromSpec(spec({tcp: {443: "echo"}}));
  assert.match(get(echo).error, /does not speak TLS/);
});

test("an access list on port 443 stops HTTPS and leaves HTTP", () => {
  const net = Network.fromSpec(spec(undefined, {acl: {lists: {WEB: [{action: "deny", proto: "tcp", dport: 443}, {action: "permit", proto: "ip"}]}, bind: {eth0: {in: "WEB"}}}}));
  assert.deepEqual(validateSpec(spec(undefined, {acl: {lists: {WEB: [{action: "deny", proto: "tcp", dport: 443}]}, bind: {eth0: {in: "WEB"}}}})).errors, []);
  assert.equal(get(net).ok, false);
  assert.equal(tcpAction(net, {src: "PC", dst: "10.0.2.10", port: 80, http: "/"}).status, 200);
});

test("Simulation mode's paused request reaches the same answer", () => {
  const net = Network.fromSpec(spec());
  let result;
  const h = startPdu(net, {do: "tcp", src: "PC", dst: "10.0.2.10", port: 443, http: "/", tls: true, body: true}, r => { result = r; });
  assert.equal(h.error, undefined);
  net.run(net.time + 10);
  assert.equal(result.status, 200);
});

test("a web proxy setting does not carry HTTPS", () => {
  const s = spec(); s.nodes[0].services = {webProxy: "10.0.2.10"};
  assert.match(get(Network.fromSpec(s)).error, /web proxy/);
});

test("the project format", () => {
  assert.deepEqual(validateSpec(spec({tcp: {443: "https"}, certificate: "www.school.lan"})).errors, []);
  assert.notDeepEqual(validateSpec(spec({certificate: "two words"})).errors, []);
});

test("a page of 300,000 characters arrives over HTTPS, as over HTTP", () => {
  const page = "a".repeat(300000);
  for (const [port, tls] of [[80, false], [443, true]]) {
    const net = Network.fromSpec(spec({tcp: {80: "http", 443: "https"}, http: {"/": page}}));
    const r = get(net, {port, tls, timeout: 30});
    assert.equal(r.error, undefined);
    assert.equal(r.body, page);
  }
});

test("a server that balances web requests says in plain words that HTTPS is not balanced, and keeps its own pages back", () => {
  const net = Network.fromSpec(spec({tcp: {443: "https"}, http: {"/": "the balancer's own page"}, balancer: {pool: ["10.0.2.11"]}}));
  const r = get(net);
  assert.equal(r.status, 503);
  assert.match(r.body, /load balancer.*HTTP only.*http:\/\//);
  assert.doesNotMatch(r.body, /own page/);
});
