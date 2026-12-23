// The console commands for internet connections and 802.11 standards.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {uciCommands, uciNotRendered, cableNotRendered} from "../src/backends/openwrt.js";
import {obscurePassword} from "../../engine/src/management.js";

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

/** The dialer of A signed in to B, typed at the console. */
function dialled() {
  const b = net(), server = at(b, "B"), client = at(b, "A");
  for (const l of ["interface g0/0", "pppoe-server address 203.0.113.1 pool 203.0.113.10 203.0.113.20", "pppoe-server authentication chap", "pppoe-server user home password secret", "no shutdown"]) ok(server, l);
  for (const l of ["interface g0/0", "pppoe enable", "pppoe-client dial-pool-number 1", "no shutdown", "exit", "interface g0/1", "ip address 192.168.1.1 255.255.255.0", "exit",
    "interface dialer 1", "ip address negotiated", "encapsulation ppp", "dialer pool 1", "ppp chap hostname home", "ppp chap password secret"]) ok(client, l);
  b.advance(5);
  return {b, client, show: at(b, "A", "priv"), sessions: () => at(b, "B", "priv").exec("show pppoe session").output};
}

test("shutdown and no shutdown on the dialer, typed, saved and after a reload", () => {
  const {b, client, show, sessions} = dialled();
  ok(client, "shutdown");
  b.advance(2);
  assert.match(ok(show, "show pppoe session"), /down[\s\S]*shut down/);
  assert.match(sessions(), /No PPPoE sessions/);
  ok(client, "no shutdown");
  b.advance(5);
  assert.match(ok(show, "show pppoe session"), /: up/);
  // saved with the dialer shut and opened again
  ok(client, "shutdown");
  const again = engineBackend(b.spec()), c = at(again, "A");
  again.advance(5);
  ok(c, "interface dialer 1"); ok(c, "no shutdown");
  again.advance(5);
  assert.match(ok(at(again, "A", "priv"), "show pppoe session"), /: up/);
  // reload with the shutdown in the startup configuration
  ok(show, "write memory");
  show.exec("reload"); show.exec("");
  b.advance(10);
  const after = at(b, "A");
  ok(after, "interface dialer 1"); ok(after, "no shutdown");
  b.advance(5);
  assert.match(ok(at(b, "A", "priv"), "show pppoe session"), /: up/);
});

test("a dialer can be deleted, with what pointed at it", () => {
  const {b, client, show} = dialled();
  for (const l of ["exit", "ip route 0.0.0.0 0.0.0.0 dialer 1", "access-list 1 permit 192.168.1.0 0.0.0.255", "ip nat inside source list 1 interface dialer 1 overload",
    "interface dialer 2", "dialer pool 1", "encapsulation ppp", "exit"]) ok(client, l);
  b.advance(5);
  assert.match(ok(show, "show pppoe session"), /Dialer2[\s\S]*Dialer1 already dials through GigabitEthernet0\/0/);
  ok(client, "no interface dialer 2");
  assert.match(client.exec("no interface dialer 1").output, /route[\s\S]*NAT|NAT[\s\S]*route/);
  const node = b.spec().nodes[0];
  assert.equal(node.dialers, undefined);
  assert.equal(node.routes, undefined);
  assert.equal(node.nat?.overload, undefined);
  b.advance(2);
  assert.match(ok(show, "show pppoe session"), /No PPPoE sessions/);
});

test("default interface on a dialer in use clears it", () => {
  const {b, client} = dialled();
  for (const l of ["exit", "ip route 0.0.0.0 0.0.0.0 dialer 1"]) ok(client, l);
  assert.doesNotMatch(client.exec("default interface dialer 1").output, /^%/);
  assert.equal(b.spec().nodes[0].dialers?.Dialer1?.pool, undefined);
});

test("the usual PPPoE lines are accepted, and what the simulator cannot do says why", () => {
  const b = net(), s = at(b, "A");
  ok(s, "interface dialer 1");
  ok(s, "ppp chap password 0 secret");
  ok(s, "ppp chap password 7 " + obscurePassword("hidden"));
  assert.match(ok(at(b, "A", "priv"), "show running-config"), /ppp chap password hidden/);
  ok(s, "ppp pap sent-username home password 0 secret");
  ok(s, "ppp authentication chap callin");
  assert.match(ok(at(b, "A", "priv"), "show running-config"), /ppp authentication chap callin/);
  ok(s, "ip mtu 1492");
  assert.equal(b.spec().nodes[0].dialers.Dialer1.mtu, 1492);
  ok(s, "no ip mtu");
  assert.equal(b.spec().nodes[0].dialers.Dialer1.mtu, undefined);
  assert.match(s.exec("ip tcp adjust-mss 1452").output, /segment size/);
  assert.doesNotMatch(s.exec("ppp chap pasword x").output, /not supported/);
  ok(s, "exit"); ok(s, "interface g0/1");
  assert.match(s.exec("ip tcp adjust-mss 1452").output, /segment size/);
  assert.match(s.exec("ip mtu 1492").output, /dialer/);
});

test("show interfaces on a dialer gives its MTU and encapsulation, not a speed", () => {
  const {show} = dialled();
  const out = ok(show, "show interfaces dialer 1");
  assert.match(out, /MTU 1492/);
  assert.match(out, /Encapsulation PPP/);
  assert.doesNotMatch(out, /[Dd]uplex|[Ss]peed/);
});

test("a serial line with CHAP, typed as on a router", () => {
  const b = engineBackend({version: 1, nodes: [{name: "A", kind: "router", model: "R2"}, {name: "B", kind: "router", model: "R2"}],
    links: [["A:Serial0/1/0", "B:Serial0/1/0", 1, {cable: "serial", dce: "A:Serial0/1/0"}]]});
  for (const [me, peer, address] of [["A", "B", "10.0.0.1"], ["B", "A", "10.0.0.2"]]) {
    const s = at(b, me);
    for (const l of [`hostname ${me}`, `username ${peer} password pw`, "interface serial0/1/0", `ip address ${address} 255.255.255.252`, "encapsulation ppp", ...(me === "A" ? ["clock rate 64000"] : []), "ppp authentication chap", "no shutdown"]) ok(s, l);
  }
  const show = at(b, "A", "priv");
  b.advance(2);
  assert.match(ok(show, "show ip interface brief"), /Se0\/1\/0\s+10\.0\.0\.1\/30\s+\S+\s+up\s+up/);
  const a = at(b, "A");
  ok(a, "username B password changed");
  assert.match(ok(show, "show ip interface brief"), /Se0\/1\/0\s+10\.0\.0\.1\/30.*down/);
  ok(a, "username B password pw");
  assert.match(ok(show, "show ip interface brief"), /Se0\/1\/0\s+10\.0\.0\.1\/30\s+\S+\s+up\s+up/);
  ok(a, "interface serial0/1/0");
  assert.match(a.exec("ppp peer B password pw").output, /%/);
});

test("a standard or a channel the other forbids says the way out", () => {
  const b = engineBackend({version: 1, nodes: [{name: "AP", kind: "host", model: "AP", wlan: {ssid: "F", channel: 6, security: "open", standard: "802.11g"}}], links: []});
  const ap = at(b, "AP");
  for (const l of ["wlan standard 802.11ac", "wlan channel 36"]) assert.match(ap.exec(l).output, /no wlan standard/, l);
});

test("a dialer's PPP encapsulation is not listed as a serial line setting that OpenWrt drops", () => {
  const {b} = dialled();
  for (const list of [uciNotRendered, cableNotRendered]) assert.deepEqual(list(b.getConfig("A"), {ports: b.ports("A")}).filter(x => /serial line/.test(x.what)), []);
});

test("an IoT device takes its adapter's standard with it between cable and radio", () => {
  const b = engineBackend({version: 1, nodes: [{name: "Lamp", kind: "host", model: "IOT-LAMP", ifaces: {FastEthernet0: "10.0.0.2/24"}}, {name: "SW", kind: "switch", model: "S8"}],
    links: [["Lamp:FastEthernet0", "SW:FastEthernet0/1"]]});
  const s = createSession(b, "Lamp", {mode: "config"}), wifi = () => b.spec().nodes[0].wifi;
  assert.equal(s.exec("no wifi ssid").output, "");
  assert.equal(wifi(), undefined, "a cabled device stays cabled");
  assert.match(s.exec("wifi standard 802.11n").output, /Join a wireless network first/);
  assert.equal(wifi(), undefined, "a standard alone does not unplug the device");
  assert.equal(b.spec().links.length, 1);
  assert.match(s.exec("wifi ssid Plant").output, /cable is taken out/);
  assert.equal(s.exec("wifi standard 802.11n").output, "");
  assert.deepEqual(wifi(), {ssid: "Plant", standard: "802.11n"});
  s.exec("no wifi ssid");
  assert.deepEqual(wifi(), {standard: "802.11n"});
  s.exec("no wifi radio");
  assert.equal(wifi(), undefined);
});
