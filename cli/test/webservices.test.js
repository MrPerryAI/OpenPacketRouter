// The commands of the host firewall, load balancer, web filter and web proxy (commands/web.json), typed at device consoles.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {validateSpec} from "../../engine/src/spec.js";

const ADDRESS = {PC: "10.0.0.1", FRONT: "10.0.0.2", BLUE: "10.0.0.3", GREEN: "10.0.0.4", PROXY: "10.0.0.5"};
const spec = () => ({version: 1, nodes: [{name: "SW", kind: "switch"},
  ...Object.entries(ADDRESS).map(([name, ip]) => ({name, kind: name === "PC" ? "host" : "server", ifaces: {eth0: ip + "/24"},
    ...(name === "PC" ? {nameServer: ADDRESS.FRONT} : name === "PROXY" ? {nameServer: ADDRESS.FRONT} : {})}))],
  links: Object.keys(ADDRESS).map((n, i) => [n + ":eth0", "SW:p" + i])});

function lab() {
  const backend = engineBackend(spec()), sessions = {};
  const run = (device, ...lines) => lines.map(line => {
    const s = sessions[device] ||= createSession(backend, device, {mode: "priv"});
    if (line.startsWith("! ")) return s.exec(line.slice(2)).output;
    s.exec("configure terminal"); const out = s.exec(line).output; s.exec("end");
    assert.doesNotMatch(out, /^%/m, `${device}: ${line}`);
    return out;
  }).at(-1);
  run("FRONT", "ip dns server", "ip host shop.example.com 10.0.0.2", "ip host play.example.com 10.0.0.2", "balancer server 10.0.0.3", "balancer server 10.0.0.4");
  for (const name of ["BLUE", "GREEN"]) run(name, "service tcp-http 80", `http page / ${name}`);
  return {backend, run, ask: (device, line) => run(device, "! " + line)};
}

test("browse shows the pages in turn and the balancer shows health and connections", () => {
  const {ask} = lab();
  assert.equal(ask("PC", "browse shop.example.com"), "HTTP 200\nBLUE");
  assert.equal(ask("PC", "browse http://shop.example.com/"), "HTTP 200\nGREEN");
  ask("FRONT", "wait 6");
  const status = ask("FRONT", "show balancer");
  assert.match(status, /Method: round robin/);
  assert.match(status, /10\.0\.0\.3 +up +0 +1/);
  assert.match(ask("PC", "browse https://shop.example.com"), /HTTPS is not simulated/);
  assert.match(ask("PC", "browse 10.0.0.5"), /Could not open the page: the connection was refused/);
});

test("the firewall commands add, order and remove rules, and count packets", () => {
  const {ask, run, backend} = lab();
  run("GREEN", "service tcp-echo 7", "firewall block in tcp port 7", "firewall allow in any from 10.0.0.1", "firewall on");
  assert.match(ask("PC", "portscan 10.0.0.4 7"), /filtered\s+7/);
  assert.match(ask("GREEN", "show firewall"), /1 +block +in +tcp +7 +any +[1-9]/);
  run("GREEN", "firewall move 2 to 1");
  assert.match(ask("PC", "portscan 10.0.0.4 7"), /open\s+7/);
  run("GREEN", "no firewall rule 1", "firewall default block", "firewall block out icmp to 10.0.0.1");
  assert.match(ask("GREEN", "show firewall"), /no rule matches: blocked/);
  assert.match(ask("PC", "ping 10.0.0.4"), /0 answered/);
  assert.deepEqual(backend.spec().nodes.find(n => n.name === "GREEN").services.hostFirewall, {enabled: true, incoming: "block",
    rules: [{action: "block", direction: "in", protocol: "tcp", port: 7}, {action: "block", direction: "out", protocol: "icmp", remote: "10.0.0.1"}]});
  // at the prompt, without entering configuration mode
  assert.equal(createSession(backend, "PC").exec("firewall on").output, "");
  assert.match(createSession(backend, "PC").exec("firewall").output, /Firewall: on/);
  run("GREEN", "no firewall");
  assert.equal(ask("GREEN", "show firewall"), "Firewall: off");
});

test("the web filter commands, the block page and the request log", () => {
  const {ask, run, backend} = lab();
  run("PROXY", "webfilter block play.example.com", "webfilter category games chess.example.com", "webfilter block-category games");
  run("PC", "proxy 10.0.0.5");
  assert.equal(ask("PC", "browse play.example.com"), "HTTP 403\nPage blocked\n\nThe web filter does not allow play.example.com: the site is on the blocked list.");
  assert.match(ask("PC", "browse shop.example.com"), /^HTTP 200/);
  const shown = ask("PROXY", "show webfilter");
  assert.match(shown, /Category games \(blocked\): chess\.example\.com/);
  assert.match(shown, /00:00:\d\d +10\.0\.0\.1 +play\.example\.com\/ +blocked/);
  run("PROXY", "webfilter hours 08:00 15:00");
  assert.match(ask("PC", "browse play.example.com"), /^HTTP 200/, "the clock is at midnight");
  ask("PROXY", "clock set 09:30:00 22 December 2026");
  assert.match(ask("PC", "browse play.example.com"), /^HTTP 403/);
  run("PROXY", "no webfilter hours", "no webfilter block play.example.com", "no webfilter category games chess.example.com");
  assert.deepEqual(backend.spec().nodes.find(n => n.name === "PROXY").services.filter, {});
  assert.equal(ask("PC", "show proxy"), "Web proxy: 10.0.0.5, port 8080");
  run("PC", "no proxy");
  assert.equal(ask("PC", "show proxy"), "Web proxy: none (pages are fetched directly)");
});

test("refused commands say what to do", () => {
  const {backend} = lab();
  const say = (device, line) => { const s = createSession(backend, device, {mode: "config"}); return s.exec(line).output; };
  assert.match(say("PROXY", "balancer sticky"), /Add a web server first/);
  assert.match(say("FRONT", "balancer server 10.0.0.2"), /own address/);
  assert.match(say("FRONT", "balancer server 10.0.0.3"), /already in the pool/);
  assert.match(say("PC", "firewall block in icmp port 7"), /ICMP has no ports/);
  assert.match(say("PC", "firewall move 1 to 2"), /There is no rule 1/);
  assert.match(say("PROXY", "webfilter block-category games"), /no category called games/);
  assert.match(say("PC", "balancer server 10.0.0.3"), /% Invalid input/);
});

test("what was typed is saved, opens again and prints the same", () => {
  const {backend, run} = lab();
  run("PC", "proxy 10.0.0.5", "firewall default block", "firewall allow in tcp port 80 from 10.0.0.2", "firewall on");
  run("FRONT", "balancer method least-connections", "balancer sticky");
  run("PROXY", "webfilter category games chess.example.com", "webfilter block-category games", "webfilter hours 22:00 06:00");
  const saved = JSON.parse(JSON.stringify(backend.spec()));
  assert.deepEqual(validateSpec(saved).errors, []);
  const again = engineBackend(saved);
  assert.deepEqual(again.spec(), saved);
  for (const name of Object.keys(ADDRESS)) {
    const text = b => createSession(b, name, {mode: "priv"}).exec("show running-config").output;
    const replay = engineBackend(spec()), s = createSession(replay, name, {mode: "config"});
    for (const line of text(backend).split("\n")) if (!/^\s*(!|end$)/.test(line)) assert.doesNotMatch(s.exec(line.trim()).output, /^%/, line);
    assert.equal(text(replay), text(backend), name);
    assert.equal(text(again), text(backend), name);
  }
});

test("practice checks open pages, and tell a blocked page from a broken one", async () => {
  const {runPracticeChecks} = await import("../src/checks.js");
  const {backend, run} = lab();
  run("PROXY", "webfilter block play.example.com");
  run("PC", "proxy 10.0.0.5");
  run("GREEN", "service tcp-echo 7", "firewall block in tcp port 7", "firewall on");
  const web = (url, result, contains) => ({type: "web", text: url, from: "PC", url, result, ...(contains ? {contains} : {})});
  const loads = "the page loads", blocked = "the web filter blocks it";
  const results = runPracticeChecks({...backend.spec(), checks: [
    web("10.0.0.3", loads, "BLUE"), web("play.example.com", blocked), web("play.example.com", loads), web("shop.example.com", blocked),
    web("10.0.0.3", loads, "PURPLE"), web("nowhere.example.com", loads),
    {type: "connect", text: "7", from: "PC", to: "10.0.0.4", port: 7, reach: false}
  ]});
  assert.deepEqual(results.map(r => r.status), ["done", "done", "no", "no", "no", "no", "done"], JSON.stringify(results, null, 1));
  assert.match(results[2].seen, /web filter blocks/);
  assert.match(results[3].seen, /is not blocked/);
});
