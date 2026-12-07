// A home wireless router is three devices of the engine in one box: a router (WAN port, LAN address, DHCP server, NAT), a
// four-port switch for the LAN sockets and an access point for the radio. Studio places them together and the setup page
// edits all three. The switch carries an empty VLAN database so it does not start with a Catalyst-style factory spanning tree: a home router's LAN sockets forward at once. Parts are found by name: NAME, NAME-LAN and NAME-AP.
const WAN = "GigabitEthernet0/0", LAN = "GigabitEthernet0/1", SWITCH_UPLINK = "GigabitEthernet0/1", AP_PORT = "FastEthernet0/8";
export const LAN_SOCKETS = ["FastEthernet0/1", "FastEthernet0/2", "FastEthernet0/3", "FastEthernet0/4"];
const clone = x => JSON.parse(JSON.stringify(x));

export const homeRouterParts = name => ({router: name, lan: `${name}-LAN`, ap: `${name}-AP`});

/** True when `name` is the router of a home router: its switch and access point exist beside it. */
export function isHomeRouter(spec, name) {
  const p = homeRouterParts(name), has = n => spec.nodes.some(x => x.name === n);
  return has(p.router) && has(p.lan) && has(p.ap) && spec.nodes.find(x => x.name === name).kind === "router";
}

const hostPart = (cidr, n) => { const [ip, len] = cidr.split("/"), o = ip.split("."); o[3] = String(n); return `${o.join(".")}`; };
const subnetOf = cidr => { const [ip, len] = cidr.split("/"), o = ip.split(".").map(Number), l = +len; const v = ((o[0] << 24 | o[1] << 16 | o[2] << 8 | o[3]) >>> 0) & (l === 0 ? 0 : (0xffffffff << (32 - l)) >>> 0);
  return `${[v >>> 24, v >>> 16 & 255, v >>> 8 & 255, v & 255].join(".")}/${l}`; };

/** The nodes and cables of a new home router with factory settings: LAN 192.168.0.1/24, DHCP on, NAT on, WAN by DHCP, open SSID. */
export function newHomeRouter(name) {
  const p = homeRouterParts(name), lanCidr = "192.168.0.1/24";
  return {
    nodes: [
      {name: p.router, kind: "router", model: "R2", about: "Home router: router part. WAN is GigabitEthernet0/0, LAN is GigabitEthernet0/1.",
        ifaces: {[WAN]: "dhcp", [LAN]: lanCidr},
        nat: {inside: [LAN], outside: [WAN], overload: {src: subnetOf(lanCidr)}},
        services: {dhcp: {name: "HOME", range: ["192.168.0.100", "192.168.0.199"], router: "192.168.0.1", lease: 86400}}},
      {name: p.lan, kind: "switch", model: "S8", vlanDb: {}, about: `Home router: LAN sockets FastEthernet0/1 to 0/4 of ${name}.`},
      {name: p.ap, kind: "host", model: "AP", about: `Home router: radio of ${name}.`, wlan: {ssid: name, channel: 6, security: "open"}},
    ],
    links: [[`${p.router}:${LAN}`, `${p.lan}:${SWITCH_UPLINK}`], [`${p.ap}:Ethernet0`, `${p.lan}:${AP_PORT}`]],
  };
}

/** The settings the page shows, read from the three devices. */
export function readSetup(spec, name) {
  const p = homeRouterParts(name), r = spec.nodes.find(n => n.name === p.router), ap = spec.nodes.find(n => n.name === p.ap);
  const wan = r.ifaces?.[WAN], lan = r.ifaces?.[LAN] || "", d = r.services?.dhcp, w = ap.wlan || {};
  return {
    wanType: wan === "dhcp" || wan === undefined || wan === null ? "dhcp" : "static", wanAddress: wan && wan !== "dhcp" ? wan : "", wanGateway: r.gw || "",
    lanAddress: lan, dhcp: !!d, dhcpFirst: d?.range?.[0] || "", dhcpLast: d?.range?.[1] || "", lease: d?.lease ?? 86400,
    ssid: w.ssid || "", channel: w.channel ?? 6, security: w.security && w.security !== "open" ? "wpa2" : "open", passphrase: w.security?.wpa2psk || "",
  };
}

/** A new spec with the page's settings applied; the engine's own validation reports anything wrong. */
export function applySetup(spec, name, s) {
  const out = clone(spec), p = homeRouterParts(name), r = out.nodes.find(n => n.name === p.router), ap = out.nodes.find(n => n.name === p.ap);
  r.ifaces = {...r.ifaces, [WAN]: s.wanType === "dhcp" ? "dhcp" : s.wanAddress, [LAN]: s.lanAddress};
  if (s.wanType === "static" && s.wanGateway) r.gw = s.wanGateway; else delete r.gw;
  r.nat = {...r.nat, overload: {src: subnetOf(s.lanAddress)}};
  const services = {...(r.services || {})};
  if (s.dhcp) services.dhcp = {name: "HOME", range: [s.dhcpFirst, s.dhcpLast], router: hostPart(s.lanAddress, +s.lanAddress.split("/")[0].split(".")[3]), lease: Number(s.lease)};
  else delete services.dhcp;
  if (Object.keys(services).length) r.services = services; else delete r.services;
  ap.wlan = {ssid: s.ssid, channel: Number(s.channel), security: s.security === "wpa2" ? {wpa2psk: s.passphrase} : "open"};
  return out;
}
