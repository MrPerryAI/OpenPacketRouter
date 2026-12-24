// HTTPS at the prompt: the service, the certificate name, browse, the saved configuration and the web check.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {checkProblem, runPracticeChecks} from "../src/checks.js";
import {validateSpec} from "../../engine/src/spec.js";

function lab() {
  const backend = engineBackend({version: 1, nodes: [{name: "PC", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "S", kind: "server", ifaces: {eth0: "10.0.0.2/24"}}],
    links: [["PC:eth0", "S:eth0"]]});
  const server = createSession(backend, "S", {mode: "config"}), pc = createSession(backend, "PC");
  const ok = line => { const out = server.exec(line).output; assert.doesNotMatch(out, /% /, line); return out; };
  return {backend, server, pc, ok};
}
const node = backend => backend.spec().nodes.find(n => n.name === "S");

test("HTTPS is turned on beside HTTP, named, browsed, saved and turned off", () => {
  const {backend, server, pc, ok} = lab();
  ok("service tcp-http 80"); ok("service tcp-https 443"); ok("http page / Hello");
  ok("https certificate www.school.lan");
  assert.deepEqual(node(backend).services.tcp, {80: "http", 443: "https"});
  assert.equal(pc.exec("browse https://10.0.0.2").output, "HTTP 200 (certificate: www.school.lan)\nHello");
  assert.equal(pc.exec("browse http://10.0.0.2").output, "HTTP 200\nHello");
  const config = server.exec("do show running-config").output;
  assert.match(config, /^service tcp-https 443$/m);
  assert.match(config, /^https certificate www\.school\.lan$/m);
  assert.deepEqual(validateSpec(backend.spec()).errors, []);
  ok("no https certificate");
  assert.equal(pc.exec("browse https://10.0.0.2/").output, "HTTP 200 (certificate: S)\nHello");
  ok("no service tcp-https 443");
  assert.match(pc.exec("browse https://10.0.0.2").output, /refused/);
  assert.equal(pc.exec("browse http://10.0.0.2").output, "HTTP 200\nHello");
});

test("a web check can ask for an https page", () => {
  const {backend, ok} = lab();
  ok("service tcp-https 443"); ok("http page / Hello");
  const check = {type: "web", from: "PC", url: "https://10.0.0.2", result: "the page loads", contains: "Hello", text: "PC opens the page"};
  assert.ok(!checkProblem(check, backend.spec()));
  const [result] = runPracticeChecks({...backend.spec(), checks: [check]});
  assert.equal(result.status, "done", result.seen);
  const [plain] = runPracticeChecks({...backend.spec(), checks: [{...check, url: "http://10.0.0.2"}]});
  assert.equal(plain.status, "no", plain.seen);
});

test("the load balancer and HTTPS refuse each other in plain words", () => {
  const backend = engineBackend({version: 1, nodes: [{name: "S", kind: "server", ifaces: {eth0: "10.0.0.2/24"}}], links: []});
  const s = createSession(backend, "S"), run = line => s.exec(line).output;
  for (const line of ["enable", "configure terminal", "balancer server 10.0.0.3"]) run(line);
  assert.match(run("service tcp-https 443"), /load balancer carries HTTP only.*no balancer/);
  run("no balancer"); assert.equal(run("service tcp-https 443"), "");
  assert.match(run("balancer server 10.0.0.3"), /load balancer carries HTTP only.*no service tcp-https 443/);
});
