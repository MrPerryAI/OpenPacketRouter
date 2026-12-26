// The R1941 and R2911 course routers: the port names older course activities print, typed as printed.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {linuxCommands} from "../src/backends/linux.js";
import {uciCommands} from "../src/backends/openwrt.js";
import {frrConfig} from "../src/backends/frr.js";
import {flashFiles} from "../../engine/src/files.js";

const ok = (run, lines) => { for (const line of lines) assert.doesNotMatch(run(line), /%/, line); };
const session = (backend, name = "R1") => { const s = createSession(backend, name); return line => s.exec(line).output; };
const blank = model => engineBackend({version: 1, nodes: [{name: "R1", kind: "router", model}, {name: "R2", kind: "router", model}],
  links: [["R1:Serial0/0/0", "R2:Serial0/0/0", 1, {cable: "serial", dce: "R1:Serial0/0/0"}]]});
const one = model => { const b = engineBackend({version: 1, nodes: [{name: "R1", kind: "router", model}], links: []}), run = session(b); ok(run, ["enable"]); return {b, run}; };

for (const [model, last] of [["R1941", 1], ["R2911", 2]]) {
  test(model + ": every short form of the port names is accepted", () => {
    const {run} = one(model);
    ok(run, ["configure terminal"]);
    for (const name of ["g0/0", "gi0/1", "G0/0", "gigabitethernet 0/0", "gigabitethernet0/1", "g 0/1", "s0/0/0", "s0/0/1", "serial 0/0/0", "se0/0/1", "g0/0.10", "gigabitethernet 0/1.20"])
      ok(run, ["interface " + name]);
    ok(run, ["interface range g0/0 - " + last, "interface range s0/0/0 - 1", "end", "show ip interface g0/0", "show interfaces s0/0/0",
      "show controllers serial 0/0/0", "show controllers s0/0/1", "show running-config interface g0/0", "show run int serial 0/0/0"]);
  });

  test(model + ": names of other hardware are refused and the message lists the ports", () => {
    const {run} = one(model);
    ok(run, ["configure terminal"]);
    for (const name of ["g0/0/0", "s0/1/0", "fa0/0", "g0/1/0"]) {
      const out = run("interface " + name);
      assert.match(out, new RegExp(`No interface ${name} on R1 \\(it has GigabitEthernet0/0, GigabitEthernet0/1, .*Serial0/0/0, Serial0/0/1\\)`), name);
    }
  });

  test(model + ": show version, inventory, flash and the interface list", () => {
    const {run} = one(model);
    assert.match(run("show version"), new RegExp(`${model} course router \\(model ${model}, fixed ports\\)`));
    assert.match(run("show version"), new RegExp(`${last + 1} GigabitEthernet interfaces\\n2 Serial interfaces`));
    const inventory = run("show inventory");
    assert.match(inventory, new RegExp(`Ports GigabitEthernet0/0-${last}[\\s\\S]*Ports Serial0/0/0-1`));
    const listed = run("show ip interface brief").split("\n").map(l => l.split(/\s+/)[0]).filter(w => /^(Gi|Se)/.test(w));
    assert.deepEqual(JSON.parse(run("show ip interface brief | json")).map(p => p.name), [...Array.from({length: last + 1}, (_, i) => "GigabitEthernet0/" + i), "Serial0/0/0", "Serial0/0/1"]);
    assert.deepEqual(listed, [...Array.from({length: last + 1}, (_, i) => "Gi0/" + i), "Se0/0/0", "Se0/0/1"]);
    assert.match(run("show flash:"), model === "R1941" ? /c1900-universalk9/ : /c2900-universalk9/);
  });

  test(model + ": the running configuration pastes back unchanged, with subinterfaces and a clocked serial link", () => {
    const first = blank(model), run = session(first);
    ok(run, ["enable", "configure terminal", "hostname Edge",
      "interface g0/0", "ip address 192.168.1.1 255.255.255.0", "description Office", "no shutdown",
      "interface g0/1", "no shutdown",
      "interface g0/1.10", "encapsulation dot1q 10", "ip address 192.168.10.1 255.255.255.0", "ipv6 address 2001:db8:10::1/64",
      "interface g0/1.99", "encapsulation dot1q 99 native", "ip address 192.168.99.1 255.255.255.0",
      ...(last === 2 ? ["interface g0/2", "ip address 172.16.2.1 255.255.255.0", "no shutdown"] : []),
      "interface s0/0/0", "ip address 10.1.1.1 255.255.255.252", "clock rate 128000", "encapsulation ppp", "no shutdown",
      "interface serial 0/0/1", "ip address 10.1.2.1 255.255.255.252", "shutdown",
      "exit", "ip route 10.20.0.0 255.255.0.0 serial 0/0/0", "ip route 10.30.0.0 255.255.0.0 s0/0/1",
      "router ospf 1", "network 10.1.1.0 0.0.0.3 area 0", "passive-interface g0/0", "end"]);
    const saved = run("show running-config");
    assert.match(saved, new RegExp("! hardware model " + model));
    for (const want of [/interface GigabitEthernet0\/1\.10/, /interface Serial0\/0\/0[\s\S]*?clock rate 128000/, /ip route 10\.20\.0\.0 255\.255\.0\.0 Serial0\/0\/0/]) assert.match(saved, want);
    const second = blank(model), paste = session(second);
    assert.match(saved, /\nend$/);
    ok(paste, ["enable", "configure terminal", ...saved.split("\n")]);
    assert.equal(paste("show running-config"), saved);
  });

  test(model + ": routes, subinterfaces and exports use the selected router's port names", () => {
    const {b, run} = one(model);
    ok(run, ["conf t", "interface gi0/" + last, "ip address 10.1.0.1 255.255.255.0",
      "interface serial 0/0/1", "ip address 10.0.0.1 255.255.255.252",
      "interface g0/0.10", "encapsulation dot1q 10", "exit",
      "ip route 10.2.0.0 255.255.0.0 s0/0/1", "no ip route 10.2.0.0 255.255.0.0 serial 0/0/1",
      "ip route 172.31.1.0 255.255.255.240 Serial0/0/1", "no ip route 172.31.1.0 255.255.255.240 Serial0/0/1",
      "ip route 10.3.0.0/16 serial 0/0/1 20", "no ip route 10.3.0.0/16 s0/0/1 20",
      "ipv6 route 2001:db8:1::/64 gigabitethernet 0/0 fe80::1", "end"]);
    assert.match(run("show interfaces g0/0.10"), /GigabitEthernet0\/0\.10/);
    assert.doesNotMatch(run("show running-config"), /ip route (?:10\.[23]\.|172\.31\.1\.)/);
    for (const render of [linuxCommands, uciCommands, frrConfig]) {
      const output = render(b.getConfig("R1"), {kind: "router", ports: b.ports("R1")}).toString();
      assert.ok(output.includes("GigabitEthernet0/" + last), render.name);
      assert.ok(output.includes("Serial0/0/1"), render.name);
    }
  });

  test(model + ": the DCE end clocks the serial line and the two routers ping", () => {
    const b = blank(model), r1 = session(b), r2 = session(b, "R2");
    ok(r1, ["enable", "conf t", "int s0/0/0", "ip address 10.1.1.1 255.255.255.252", "clock rate 64000", "no shutdown", "end"]);
    ok(r2, ["enable", "conf t", "int s0/0/0", "ip address 10.1.1.2 255.255.255.252", "no shutdown", "end"]);
    b.advance(5);
    assert.match(r1("show controllers serial 0/0/0"), /DCE/);
    assert.match(r2("show controllers serial 0/0/0"), /DTE/);
    assert.match(r1("ping 10.1.1.2"), /100% success/);
  });
}

test("an R4331 still refuses g0/0, in plain words", () => {
  const {run} = one("R4331");
  ok(run, ["conf t"]);
  assert.match(run("interface g0/0"), /No interface g0\/0 on R1 \(it has GigabitEthernet0\/0\/0, /);
});

test("the image names of the routers that were already here do not change", () => {
  for (const model of [undefined, "R2", "R4321", "R4331"]) assert.match(Object.keys(flashFiles({kind: "router", model}))[0], /^c2900-/, String(model));
});

for (const [model, enc] of [["R1941", "hdlc"], ["R2911", "ppp"]]) test(model + ": IPv6 exit routes cross a clocked " + enc + " line", () => {
  const b = blank(model), run = session(b), peer = session(b, "R2");
  ok(run, ["enable", "conf t", "int s0/0/0", "clock rate 64000", "encapsulation " + enc,
    "ipv6 address 2001:db8:1::1/64", "no shut", "exit", "ipv6 route 2001:db8:2::/64 serial 0/0/0", "end"]);
  ok(peer, ["enable", "conf t", "int s0/0/0", "encapsulation " + enc, "ipv6 address 2001:db8:1::2/64",
    "no shut", "int loopback 1", "ipv6 address 2001:db8:2::1/64", "end"]);
  b.advance(5);
  assert.match(run("ping 2001:db8:2::1"), /100% success/);
  assert.match(run("show ipv6 route"), /S  2001:db8:2::\/64 out Serial0\/0\/0$/m);
  const config = b.getConfig("R1"), opts = {kind: "router", ports: b.ports("R1")};
  assert.match(String(linuxCommands(config, opts)), /ip -6 route add 2001:db8:2::\/64 dev Serial0\/0\/0/);
  assert.match(String(frrConfig(config, opts)), /ipv6 route 2001:db8:2::\/64 Serial0\/0\/0/);
  assert.match(String(uciCommands(config, opts)), /route6_0\.interface='[^']+'/);
  const saved = run("show running-config"), paste = session(blank(model));
  assert.match(saved, /^ipv6 route 2001:db8:2::\/64 Serial0\/0\/0$/m);
  ok(paste, ["enable", "conf t", ...saved.split("\n")]);
  assert.equal(paste("show running-config"), saved);
  ok(run, ["conf t", "no ipv6 route 2001:db8:2::/64 s0/0/0", "end"]);
  assert.doesNotMatch(run("show running-config"), /ipv6 route/);
});
