// Networks that put on a cable the kinds of frame the examples do not all reach, for the capture and counter tests. Every frame is kept
// twice over: the live one (what a counter measures) and the copy a front end records (what a saved capture is made from).
import fs from "node:fs";
import {ACTIONS, loadSpec, newPhoneMac, tftpCopy} from "../src/index.js";
import {tcpRequest} from "../src/tcp.js";
import {wireReplacer} from "../src/ipsec.js";

const root = new URL("../../", import.meta.url);
const example = name => JSON.parse(fs.readFileSync(new URL(`examples/${name}/spec.json`, root)));
const actionsOf = name => { const file = new URL(`examples/${name}/actions.json`, root); return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : []; };

export const recorded = f => JSON.parse(JSON.stringify(f, wireReplacer));

function watch(spec, during, seconds = 40) {
  const net = loadSpec(spec), frames = [];
  (net.taps ||= new Set()).add((node, port, live) => frames.push({time: net.time, from: `${node.name}:${port}`, live, frame: recorded(live)}));
  net.run(net.time + seconds);
  during?.(net);
  net.run(net.time + 5);
  return frames;
}
const act = (net, a, s = 1) => { ACTIONS[a.do].run(net, a); net.run(net.time + s); };
const ping = (net, src, dst, extra) => act(net, {do: "ping", src, dst, ...extra}, 3);

// ---- two sites across a provider: H1 - R1 - ISP - R2 - H2
const ends = (r1, r2) => ({version: 1, nodes: [
  {name: "H1", kind: "host", ifaces: {eth0: "10.1.0.10/24"}, gw: "10.1.0.1"},
  {name: "R1", kind: "router", ...r1},
  {name: "ISP", kind: "router", ifaces: {eth0: "203.0.113.2/30", eth1: "198.51.100.2/30"}},
  {name: "R2", kind: "router", ...r2},
  {name: "H2", kind: "server", ifaces: {eth0: "10.2.0.10/24"}, gw: "10.2.0.1", services: {tcp: {80: "http"}, http: {"/": "x".repeat(4000)}}},
], links: [["H1:eth0", "R1:eth0"], ["R1:eth1", "ISP:eth0"], ["ISP:eth1", "R2:eth0"], ["R2:eth1", "H2:eth0"]]});
const KEY = "Sekret-7b-key";
const sites = {
  R1: {lan: "10.1.0.0/24", wan: "203.0.113.1", out: "eth1", via: "203.0.113.2", tunnel: "172.16.0.1", id: "1.1.1.1", ifaces: {eth0: "10.1.0.1/24", eth1: "203.0.113.1/30"}},
  R2: {lan: "10.2.0.0/24", wan: "198.51.100.1", out: "eth0", via: "198.51.100.2", tunnel: "172.16.0.2", id: "2.2.2.2", ifaces: {eth0: "198.51.100.1/30", eth1: "10.2.0.1/24"}},
};
const peer = r => sites[r === "R1" ? "R2" : "R1"];
const policy = {"10": {encryption: "aes", hash: "sha", authentication: "pre-share", group: 14}};
const transform = extra => ({TS: {encryption: "aes", integrity: "sha", ...extra}});
/** A GRE tunnel between the two, with OSPF over it; `protect` puts IPsec around it. */
const tunnelEnd = (r, {protect = false, tunnel = {}} = {}) => ({
  ifaces: {...sites[r].ifaces, Tunnel0: `${sites[r].tunnel}/30`}, routes: [["0.0.0.0/0", sites[r].via]],
  tunnels: {Tunnel0: {source: sites[r].out, destination: peer(r).wan, ...(protect ? {protection: "PROT"} : {}), ...tunnel}},
  ospf: {routerId: sites[r].id, networks: ["172.16.0.0/30", sites[r].lan]},
  ...(protect ? {crypto: {isakmp: {policies: policy, keys: {[peer(r).wan]: KEY}}, transformSets: transform({mode: "transport"}), profiles: {PROT: {transformSet: "TS"}}}} : {}),
});
/** A crypto map VPN, IKEv1 or IKEv2. */
function mapEnd(r, {version = 1, key = KEY} = {}) {
  const to = peer(r).wan;
  return {
    ifaces: sites[r].ifaces, routes: [["0.0.0.0/0", sites[r].via]],
    crypto: {transformSets: transform(), bind: {[sites[r].out]: "VPN"}, maps: {VPN: {"10": {peer: to, transformSet: "TS", acl: "VPN", ...(version === 2 ? {ikev2Profile: "PROF"} : {})}}},
      ...(version === 2 ? {ikev2: {keyrings: {KR: {OTHER: {address: to, key}}}, profiles: {PROF: {remote: to, keyring: "KR", authLocal: true, authRemote: true}}}}
        : {isakmp: {policies: policy, keys: {[to]: key}}})},
    acl: {lists: {VPN: [{action: "permit", src: sites[r].lan, dst: peer(r).lan}]}, bind: {}},
  };
}
const traffic = net => {
  ping(net, "H1", "10.2.0.10");
  ping(net, "H1", "10.2.0.10", {size: 1472});   // more than the tunnel takes: fragments
  tcpRequest(net, "H1", "10.2.0.10", 80, {http: "/", body: true});
  net.run(net.time + 5);
};

function ospfAuth(kind) {
  const r = (n, lan) => ({name: `R${n}`, kind: "router", ifaces: {eth0: `10.0.12.${n}/30`, eth1: lan},
    ospf: {routerId: `${n}.${n}.${n}.${n}`, networks: ["10.0.0.0/8"], areas: {"0.0.0.0": {authentication: kind}},
      interfaces: {eth0: {hello: 2, dead: 8, ...(kind === "simple" ? {authenticationKey: "pass1234"} : {messageDigestKeys: {7: "pass1234"}})}}}});
  return {nodes: [r(1, "10.1.1.1/24"), r(2, "10.2.2.1/24")], links: [["R1:eth0", "R2:eth0"]]};
}

const mac = name => newPhoneMac(name);
const phones = {version: 1, nodes: [
  {name: "SW1", kind: "switch", cdp: true, vlanDb: {"20": {}}, vlans: {p1: {access: 1, voice: 20}, p2: {access: 1, voice: 20}, up: {trunk: [1, 20], native: 1}}},
  {name: "R1", kind: "router", ifaces: {"eth0.20": "10.0.20.1/24"}, services: {dhcp: {name: "VOICE", range: ["10.0.20.100", "10.0.20.110"], router: "10.0.20.1", option150: "10.0.20.1"}},
    telephony: {maxEphones: 4, maxDn: 8, sourceAddress: "10.0.20.1", lines: {1: "1001", 2: "1002"}, phones: {1: {mac: mac("PH1"), buttons: {1: 1}}, 2: {mac: mac("PH2"), buttons: {1: 2}}}}},
  {name: "PH1", kind: "host", model: "IP-PHONE", mac: mac("PH1")},
  {name: "PH2", kind: "host", model: "IP-PHONE", mac: mac("PH2")},
], links: [["PH1:FastEthernet0", "SW1:p1"], ["PH2:FastEthernet0", "SW1:p2"], ["R1:eth0", "SW1:up"]]};

const AAA_KEY = "sharedkey1";
const logins = group => watch({nodes: [
  {name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/24"}, management: {
    aaa: {newModel: true, login: {default: [group]}, acct: {default: {when: "start-stop", methods: [group]}}},
    radius: {servers: [{name: "A", address: "10.0.0.10", key: AAA_KEY}]}, tacacs: {servers: [{name: "B", address: "10.0.0.10", key: AAA_KEY}]}}},
  {name: "SRV", kind: "server", ifaces: {eth0: "10.0.0.10/24"}, services: {
    radius: {clients: {"10.0.0.1": AAA_KEY}, users: {net: "serverpass"}}, tacacs: {clients: {"10.0.0.1": AAA_KEY}, users: {net: "serverpass"}}}},
], links: [["R1:eth0", "SRV:eth0"]]}, net => {
  act(net, {do: "aaa", src: "R1", kind: "login", line: "vty", username: "net", password: "serverpass"}, 3);
  act(net, {do: "aaa", src: "R1", kind: "stop", line: "vty", username: "net"}, 3);
}, 5);

const dot1x = {nodes: [{name: "SW", kind: "switch", ifaces: {vlan99: "10.0.99.2/24"}, vlans: {p1: {access: 10}, p24: {access: 99}},
  management: {aaa: {newModel: true, dot1x: {default: ["radius"]}}, radius: {timeout: 1, retransmit: 0, servers: [{name: "S", address: "10.0.99.10", key: "Shared1Key"}]}},
  dot1x: {system: true, ports: {p1: {control: "auto", pae: "authenticator", txPeriod: 2}}}},
{name: "SRV", kind: "server", ifaces: {eth0: "10.0.99.10/24"}, services: {radius: {clients: {"10.0.99.2": "Shared1Key"}, users: {alice: "Alice1Pass"}}}},
{name: "PC", kind: "host", ifaces: {eth0: "10.0.10.11/24"}, supplicant: {username: "alice", password: "Alice1Pass"}}],
links: [["SRV:eth0", "SW:p24"], ["PC:eth0", "SW:p1"]]};
const files = {nodes: [{name: "A", kind: "host", ifaces: {eth0: "192.0.2.1/24"}},
  {name: "S", kind: "server", ifaces: {eth0: "192.0.2.2/24"}, services: {tftp: {files: {notes: {hex: "ff0010".repeat(400)}}}}}], links: [["A:eth0", "S:eth0"]]};

const web = text => ({tcp: {80: "http"}, http: {"/": text}});
const site = (name, ip, services, extra) => ({name, kind: name === "PC" ? "host" : "server", ifaces: {eth0: `${ip}/24`}, services, ...extra});
const balanced = {nodes: [
  site("PC", "10.0.0.1", {}, {nameServer: "10.0.0.2"}),
  site("FRONT", "10.0.0.2", {dns: {"shop.example.com": "10.0.0.2"}, balancer: {pool: ["10.0.0.3"]}}),
  site("BLUE", "10.0.0.3", web("Blue")),
  site("PROXY", "10.0.0.5", {filter: {sites: ["blocked.example.com"]}}, {nameServer: "10.0.0.2"}),
  {name: "S", kind: "switch"}],
  links: ["PC", "FRONT", "BLUE", "PROXY"].map((n, i) => [`${n}:eth0`, `S:p${i}`])};

const vlanSharing = {nodes: [
  {name: "S1", kind: "switch", vlans: {t: {trunk: "all"}}, vtp: {mode: "server", domain: "lab", password: "pw", revision: 4}, vlanDb: {"10": {name: "sales"}, "20": {state: "suspend"}}},
  {name: "S2", kind: "switch", vlans: {t: {trunk: "all"}}, vtp: {mode: "client", domain: "lab", password: "pw"}, vlanDb: {}},
], links: [["S1:t", "S2:t"]]};

export const SCENARIOS = {
  "VLAN sharing": () => watch(vlanSharing, null),
  "GRE with a key and keepalives": () => watch(ends(tunnelEnd("R1", {tunnel: {key: 7, keepalive: {seconds: 5, retries: 3}}}), tunnelEnd("R2", {tunnel: {key: 7, keepalive: {seconds: 5, retries: 3}}})), traffic),
  "GRE inside IPsec": () => watch(ends(tunnelEnd("R1", {protect: true}), tunnelEnd("R2", {protect: true})), traffic, 60),
  "IKEv1 and ESP": () => watch(ends(mapEnd("R1"), mapEnd("R2")), traffic),
  "IKEv2 and ESP": () => watch(ends(mapEnd("R1", {version: 2}), mapEnd("R2", {version: 2})), traffic),
  "IKE that fails": () => watch(ends(mapEnd("R1"), mapEnd("R2", {key: "another-key"})), traffic),
  "OSPF with a password": () => watch(ospfAuth("simple"), null, 60),
  "OSPF with MD5": () => watch(ospfAuth("md5"), null, 60),
  "Phones and a call": () => watch(phones, net => {
    act(net, {do: "phone", src: "PH1", op: "call", number: "1002"}); act(net, {do: "phone", src: "PH2", op: "answer"}, 3); act(net, {do: "phone", src: "PH1", op: "hangup"});
  }, 15),
  "RADIUS logins": () => logins("radius"),
  "TACACS+ logins": () => logins("tacacs+"),
  "Load balancer and web filter": () => watch(balanced, net => {
    tcpRequest(net, "PC", "10.0.0.2", 80, {http: "/", host: "shop.example.com", body: true});
    tcpRequest(net, "PC", "10.0.0.5", 8080, {http: "http://shop.example.com/", host: "shop.example.com", body: true});
    net.run(net.time + 20);
  }, 5),
  "802.1X": () => watch(dot1x, null),
  "TFTP": () => watch(files, net => { tftpCopy(net, "A", "192.0.2.2", "notes"); }, 2),
  ...Object.fromEntries(["wlc-enterprise", "services-lab"].map(name =>
    [name, () => watch(example(name), net => { for (const a of actionsOf(name)) { try { act(net, a); } catch { /* an action of the lab's answer */ } } })])),
};

