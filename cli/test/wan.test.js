// The console commands for internet connections and 802.11 standards.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {uciCommands, uciNotRendered} from "../src/backends/openwrt.js";

const at = (b, device, mode = "config") => createSession(b, device, {mode});
const ok = (s, line) => { const r = s.exec(line); assert.ok(!r.output.includes("%"), `${line}: ${r.output}`); return r.output; };
const net = () => engineBackend({version: 1, nodes: [{name: "A", kind: "router", model: "R2"}, {name: "B", kind: "router", model: "R2"},
  {name: "M", kind: "modem", model: "CABLE-MODEM"}, {name: "ISP", kind: "cloud", model: "ISP"}],
  links: [["A:GigabitEthernet0/0", "M:Ethernet0"], ["M:Line0", "ISP:Coax1"], ["ISP:Uplink1", "B:GigabitEthernet0/0"]]});

test("a dialer signs in, and the settings come back in the configuration", () => {
  const b = net(), server = at(b, "B"), client = at(b, "A");
  for (const l of ["interface g0/0", "pppoe-server address 203.0.113.1 pool 203.0.113.10 203.0.113.20", "pppoe-server authentication chap", "pppoe-server user home password secret", "no shutdown"]) ok(server, l);
  for (const l of ["interface g0/0", "pppoe enable", "pppoe-client dial-pool-number 1", "no shutdown", "exit", "interface dialer 1", "ip address negotiated", "encapsulation ppp", "dialer pool 1",
    "ppp chap hostname home", "ppp chap password secret"]) ok(client, l);
  const show = at(b, "A", "priv");
  b.advance(5);
  assert.match(ok(show, "show pppoe session"), /Dialer1 over GigabitEthernet0\/0: up/);
  assert.match(ok(show, "show ip interface brief"), /Dialer1\s+203\.0\.113\.10\/32\s+PPP/);
  ok(client, "exit"); ok(client, "ip route 0.0.0.0 0.0.0.0 dialer 1");
  assert.deepEqual(b.spec().nodes[0].routes, [["0.0.0.0/0", "Dialer1"]]);
  const uci = uciCommands(b.getConfig("A"), {ports: b.ports("A")});
  for (const line of ["set network.Dialer1.proto='pppoe'", "set network.Dialer1.device='GigabitEthernet0/0'", "set network.Dialer1.username='home'"]) assert.ok(uci.includes(line), line);
  assert.ok(uciNotRendered(b.getConfig("B"), {ports: b.ports("B")}).some(x => x.what === "the PPPoE server"));
  const config = ok(show, "show running-config");
  for (const line of ["pppoe enable", "dialer pool 1", "ip address negotiated", "ppp chap password secret"]) assert.ok(config.includes(line), line);
  assert.match(ok(show, "speedtest 203.0.113.1"), /Download:.*Mb\/s/);
});

test("a modem and the provider have no console, and commands are refused where they do not belong", () => {
  const b = net();
  assert.throws(() => at(b, "M"), /is a modem/);
  assert.throws(() => at(b, "ISP"), /provider/);
  const s = at(b, "A");
  ok(s, "interface g0/0");
  assert.match(s.exec("ppp authentication chap").output, /not supported/);
  assert.match(s.exec("ip address negotiated").output, /%/);
});

test("an access point takes a standard and a width, and the client keeps its adapter's standard", () => {
  const b = engineBackend({version: 1, nodes: [{name: "AP", kind: "host", model: "AP", wlan: {ssid: "F", channel: 36, security: "open"}},
    {name: "LT", kind: "host", model: "WLAPTOP", pos: [5, 0], wifi: {}}], links: []});
  const ap = at(b, "AP"), lt = at(b, "LT");
  ok(ap, "wlan standard 802.11ax"); ok(ap, "wlan width 80");
  ok(lt, "wifi standard 802.11ac"); ok(lt, "wifi ssid F");
  b.advance(5);
  assert.match(ok(at(b, "AP", "priv"), "show wlan"), /802\.11ax[\s\S]*80 MHz/);
  assert.match(ok(at(b, "AP", "priv"), "show wlan clients"), /802\.11ac \d+/);
  assert.match(ok(at(b, "LT", "priv"), "show running-config"), /wifi standard 802\.11ac/);
});
