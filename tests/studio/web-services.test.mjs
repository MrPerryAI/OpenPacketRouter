// Studio: the web services' settings survive a project file, the command prompt's commands work, and Simulation shows both TCP connections.
import test from "node:test";
import assert from "node:assert/strict";
import {cliState, fileToProject, getState, load, projectToFile, runCli, runDeviceAction, setMode, specJson} from "../../studio/src/store.js";

test("balancer, filter, proxy and firewall round trip through a project file, and Simulation shows each connection", () => {
  setMode("sim");
  const names = ["PC", "FRONT", "WEB", "PROXY"];
  const spec = {version: 1, name: "Web", nodes: [{kind: "switch", name: "SW"}, ...names.map((name, i) => ({name, kind: i ? "server" : "host", ifaces: {eth0: `10.0.0.${i + 1}/24`}}))],
    links: names.map((name, i) => [`${name}:eth0`, `SW:p${i}`])};
  spec.nodes[3].services = {tcp: {80: "http"}, http: {"/": "Hello"}};
  assert.ok(load(spec, [], "Web", {keepHash: true}));
  for (const [device, line] of [["PC", "proxy 10.0.0.4"], ["PC", "firewall default block"], ["PC", "firewall on"],
    ["FRONT", "balancer server 10.0.0.3"], ["PROXY", "webfilter block example.org"]]) {
    const r = runCli(device, line);
    assert.ok(r.ok, `${line}: ${r.output}`);
  }
  const saved = JSON.parse(specJson());
  const project = fileToProject(projectToFile({spec: saved, actions: [], layout: getState().pos}));
  assert.ok(load(project.spec, [], "Reopened", {keepHash: true}));
  assert.deepEqual(JSON.parse(specJson()), saved);

  const browse = site => runDeviceAction("PC", {do: "tcp", dst: site, port: 80, http: "/", body: true});
  // the site is named by address here: FRONT, which passes the request to WEB
  assert.equal(browse("10.0.0.2").body, "Hello");
  const tcp = getState().sim.steps.filter(s => /TCP/i.test(s.desc));
  for (const name of names) assert.ok(tcp.some(s => s.from === name), `${name} sends TCP segments in Simulation`);
  assert.equal(browse("example.org").status, 403);
  assert.deepEqual(cliState("PROXY").webLog.map(e => e.site), ["10.0.0.2", "example.org"]);
  assert.equal(cliState("FRONT").balancer[0].total, 1);
  assert.match(runCli("FRONT", "show balancer").output, /10\.0\.0\.3 +\S+ +0 +1/);
});
