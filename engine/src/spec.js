// The network spec format (version 1) and the action runner shared by the CLI and the validators.
//
// A spec is plain JSON:  {"version": 1, "name", "about", "nodes": [...], "links": [[aRef, bRef, delayMs?], ...]}
// An actions file is a JSON array: [{"do": "ping", "src", "dst", ...}, ...]
// docs/spec-format.md is the reference. `version` may be left out (it means 1), so every spec written
// before the format had a number still loads unchanged.
//
// Validation collects every problem (with a JSON path) instead of stopping at the first, so a person or
// an agent editing a spec can fix them all in one pass. Keys a later engine feature adds (VLANs, link
// capacity, DHCP …) are reported as warnings, not errors, until they are registered here.

import {checkTelephony} from "./telephony.js";
import {iotProblems, deviceAction} from "./things.js";
import {publishAction, subscribeAction} from "./mqtt.js";
import {modbusAction} from "./modbus.js";
import {checkMacs} from "./macs.js";
export {pinMacs} from "./pinmacs.js";
import {phoneAction} from "./phonecall.js";
import {dot1xProblems} from "./dot1x-config.js";
import {ENCRYPTION, DPD_MODES, INTEGRITY, GROUPS} from "./ipsec.js";
import {DHCP6_TYPE} from "./dhcp6.js";
import {effectiveSeqs} from "./acl.js";
import {checkQos, qosReport} from "./qos.js";
import {validFiles, fileSize, FLASH_CAPACITY} from "./files.js";
import {Network} from "./network.js";
import {groupProblem, groupInterface} from "./igmp.js";
import {serviceProblems} from "./service-config.js";
import {captureStartup, hostnameOf, managementProblems, revealPassword, startupProblems, validHostname} from "./management.js";
export {startupProblems} from "./management.js";
import {netmgmtProblems} from "./netmgmt.js";
import {snmpAction} from "./snmp.js";
import {tcpAction, managementAction, aaaAction} from "./tcp.js";
import {dialogAction} from "./stream.js";
import {scanAction, parsePorts} from "./scan.js";
import {validFtp, ftpAction} from "./ftp.js";
import {validMail, mailSend, mailReceive} from "./mail.js";
import {dhcp, dhcpRelease, dhcpRenew, dhcpWarmup, dhcpClearBindings, dhcpClearConflicts} from "./dhcp.js";
import {reverseName, recordProblems, QUERY_TYPES} from "./dnsrecords.js";
import {ping, traceroute, dns, addressResult, resolve, byName, udpRequest, syslogSend, ntpQuery, FACILITIES, SEVERITIES, stackOf} from "./apps.js";
import {parseCidr, inSubnet, ipToInt} from "./addr.js";
import {isLinkLocal6, linkLocalsOf, ip6ToInt, isIp6, isCidr6, parseCidr6, inSubnet6} from "./addr6.js";
import {parseRate, queueStats} from "./link.js";
import {analyzeCable, DETAIL_KEYS, mediaOf, CABLES, MEDIA, ENCAPSULATIONS, CLOCK_RATE_RANGE} from "./cable.js";
import {isBuiltinVlan, VLAN_STATES} from "./vlandb.js";
import {DTP_MODES} from "./dtp.js";
import {VTP_MODES, vtpShares} from "./vtp.js";
import {MODELS, moduleSlots, modelNames, modelPorts, nodeModelPorts, isLayer2} from "./models.js";
import {checkWith} from "./unplugged.js";
import {layer2Warning} from "./layer2.js";
import {checkPower, notRunning} from "./poe.js";
import {isTunnelName} from "./gre.js";
import {speedTest} from "./speedtest.js";
import {modemProblems, wanProblems} from "./wan-config.js";

import {CHANNELS, RADIO, textBytes} from "./wireless-frames.js";
import {STANDARDS, bandsOf, bandOf, widthsOf} from "./radio.js";

export const SPEC_VERSION = 1;
export const RESULT_FORMAT = "openpacketrouter.result/1";

const KINDS = ["switch", "router", "host", "server", "hub", "cloud", "modem"];
const NODE_KEYS = {
  common: ["name", "hostname", "kind", "about", "model", "powerOff", "startupConfig", "management", "shutdown", "descriptions"],   // shutdown: interfaces turned off by the administrator (an SVI, a port-channel, a router/host interface); descriptions: {iface: "text"}, notes only   // model: a hardware model with fixed ports (engine/src/models.js)
  switch: ["slaac", "ipv6UnicastRouting", "ra", "lldp", "lldpPorts", "flash", "bootMonitor", "configOld", "vlanDatDeleted", "services", "ipRouting", "acl", "acl6", "ifaces6", "linkLocal6", "ipv6Enable", "routes6", "gw6", "dad", "autoMdix", "media", "ethernet", "blocked", "staticMacs", "stp", "vlans", "vlanNames", "vlanIds", "vlanDb", "vtp", "cdp", "ifaces", "secondary", "routes", "gw", "agingTime", "channels", "channelProtocol", "forwardLldp", "portSecurity", "errdisable", "stormControl", "monitor", "dhcpSnooping", "poe", "dot1x", "igmp"],   // forwardLldp: true lets LLDP frames through (bridge group_fwd_mask 0x4000);   // vlanNames: {"10": "sales"} (labels only); stp/vlans: engine/src/stp.js; ifaces = SVIs (Layer 3 switch)
  router: ["modules", "ipv6UnicastRouting", "nativeSubinterfaces", "subifVlan", "flash", "bootMonitor", "configRegister", "nameServer", "autoMdix", "media", "ethernet", "clockRate", "encapsulation", "ifaces", "secondary", "ifaces6", "linkLocal6", "ipv6Enable", "routes6", "gw6", "ra", "dhcp6", "dhcp6Pools", "dad", "routes", "gw", "services", "ospf", "ospfInterfaces", "rip", "bgp", "eigrp", "ripng", "ospf6", "bandwidth", "arpTimeout", "acl", "acl6", "nat", "firewall", "lldp", "cdp", "vrrp", "hsrp", "telephony", "tunnels", "crypto"],      // tunnels: engine/src/gre.js; crypto: engine/src/ipsec.js; firewall: engine/src/firewall.js, ospf: engine/src/ospf.js, rip: engine/src/rip.js, acl: engine/src/acl.js, nat: engine/src/nat.js

  host: ["iot", "mac", "powerAdapter", "nameServer", "autoMdix", "media", "ethernet", "ifaces", "ifaces6", "linkLocal6", "routes6", "gw6", "slaac", "dhcp6", "dad", "routes", "gw", "services", "lldp"],         // lldp: engine/src/lldp.js
  hub: [],   // a hub or repeater takes no settings (engine/src/network.js Hub, duplex.js)
  cloud: [],   // the provider's access network (wan.js)
  modem: ["modem"],   // {down?, up?, delay?, telephone?, filter?} (wan-line.js)
  server: ["nameServer", "autoMdix", "media", "ethernet", "ifaces", "ifaces6", "linkLocal6", "routes6", "gw6", "slaac", "dhcp6", "dad", "routes", "gw", "services", "lldp"],
};
/** Features add their node keys here: registerNodeKeys("switch", ["stp", "vlans"]). */
/** Every node key the format accepts for a kind (the CLI coverage test reads this). */
export const nodeKeys = kind => [...NODE_KEYS.common, ...(NODE_KEYS[kind] || [])];
/** Causes that can err-disable a port (and be listed in a node's errdisable.recovery). A feature that err-disables ports adds its cause here. */
export const ERRDISABLE_CAUSES = ["psecure-violation", "bpduguard", "dhcp-rate-limit", "arp-inspection", "security-violation", "storm-control"];
for (const kind of ["router", "switch"]) registerNodeKeys(kind, ["pendingOspf", "pendingVrrp"]);
registerNodeKeys("switch", ["channelBalance", "defaultGateway", "portOptions", "lacpPriority", "dhcpDisabled", "unplugged"]);   // unplugged: settings Studio puts aside while a port has no cable
registerNodeKeys("router", ["pendingOspf6", "pendingHsrp", "dhcpDisabled"]);
for (const kind of ["router", "switch", "host", "server"]) registerNodeKeys(kind, ["pendingPools", "routeNames"]);
registerNodeKeys("router", ["pppoeClient", "dialers", "pppoeServer", "ppp"]);   // pppoe.js, and authentication on serial PPP (cable.js)
registerNodeKeys("router", ["qos"]);   // qos.js
registerNodeKeys("switch", ["ospf", "ospfInterfaces", "rip", "eigrp", "pendingHsrp", "hsrp", "vrrp", "bandwidth", "arpTimeout"]);   // Layer 3 switches
export function registerNodeKeys(kind, keys) { (NODE_KEYS[kind] ||= []).push(...keys); }
registerNodeKeys("host", ["wlan", "wifi", "range", "pos", "controller"]);
registerNodeKeys("server", ["wlc"]);
registerNodeKeys("host", ["supplicant"]);
for (const kind of ["host", "server"]) registerNodeKeys(kind, ["pcFiles"]);
for (const kind of ["switch", "router", "host", "server", "cloud", "modem"]) registerNodeKeys(kind, ["macs"]);   // the hardware's MAC addresses (macs.js)

/** "FastEthernet0/1-FastEthernet0/24, GigabitEthernet0/1-GigabitEthernet0/2" style summary of a model's ports, for messages. */
const portSummary = (model, node) => { const ps = node ? nodeModelPorts(node) : modelPorts(model); return ps.length > 6 ? `${ps.length} ports, ${ps[0].name} to ${ps[ps.length - 1].name}` : ps.map(x => x.name).join(", "); };
const isObj = x => x !== null && typeof x === "object" && !Array.isArray(x);
const radiusText = (value, max) => typeof value === "string" && value.length > 0 &&
  textBytes(value).length <= max && !/[\x00-\x1f\x7f]/.test(value);
const radiusSettings = value => isObj(value) && Object.keys(value).every(k => k === "address" || k === "secret") &&
  isIp(value.address) && radiusText(value.secret, 253);
const privilegeMap = value => value === undefined || (isObj(value) && Object.values(value).every(n => Number.isInteger(n) && n >= 0 && n <= 15));
const sealedText = v => typeof v === "string" && /^(?:[a-f0-9]{2}){0,128}$/.test(v);   // a password in its saved form
const telnetPassword = v => typeof v === "string" && /^[ -~]{0,128}$/.test(v);
const revealed = v => { try { return revealPassword(v); } catch { return null; } };   // null: not the saved form of any text
const radiusService = value => isObj(value) && Object.keys(value).every(k => ["clients", "users", "privilege", "vlan", "voice"].includes(k)) && privilegeMap(value.privilege) &&
  (value.vlan === undefined || (isObj(value.vlan) && Object.values(value.vlan).every(v => radiusText(v, 32)))) && (value.voice === undefined || (isObj(value.voice) && Object.values(value.voice).every(v => v === true))) &&
  isObj(value.clients) && Object.entries(value.clients).every(([ip, secret]) => isIp(ip) && radiusText(secret, 253)) &&
  isObj(value.users) && Object.entries(value.users).every(([name, password]) => radiusText(name, 253) && radiusText(password, 128));

function checkWireless(n, path, err) {
  const fail = (key, message) => err(`${path}.${key}`, message);
  const ssid = s => typeof s === "string" && textBytes(s).length >= 1 && textBytes(s).length <= 32;
  const passphrase = s => typeof s === "string" && /^[ -~]{8,63}$/.test(s);
  const security = (value, key) => {
    if (value !== "open" && !(isObj(value) && Object.keys(value).length === 1 && passphrase(value.wpa2psk)))
      fail(key, "Choose open security or a WPA2 passphrase of 8 to 63 printable ASCII characters.");
  };
  const wlanSettings = (w, key, managed = false) => {
    if (!ssid(w.ssid)) fail(`${key}.ssid`, "An SSID must be 1 to 32 bytes.");
    if (!managed || w.security !== "enterprise") security(w.security, `${key}.security`);
    if (w.hidden !== undefined && typeof w.hidden !== "boolean") fail(`${key}.hidden`, "Hidden must be true or false.");
    if (w.vlan !== undefined && !(Number.isInteger(w.vlan) && w.vlan >= 1 && w.vlan <= 4094))
      fail(`${key}.vlan`, "Choose a VLAN from 1 to 4094.");
  };
  if (n.controller !== undefined) {
    if (n.model !== "LAP") fail("controller", "Only a lightweight access point can join a controller.");
    else if (!isIp(n.controller)) fail("controller", "Enter the controller's IPv4 address.");
  }
  if (n.wlc !== undefined) {
    if (n.model !== "WLC") fail("wlc", "WLAN controller settings require the WLC model.");
    else if (!isObj(n.wlc) || !isObj(n.wlc.wlans)) fail("wlc", "Enter WLANs by ID under wlans.");
    else {
      if (n.wlc.radius !== undefined && !radiusSettings(n.wlc.radius)) fail("wlc.radius", "Enter the RADIUS server IPv4 address and shared secret.");
      for (const key of Object.keys(n.wlc)) if (key !== "wlans" && key !== "radius") fail(`wlc.${key}`, "Unknown controller setting.");
      for (const [id, w] of Object.entries(n.wlc.wlans)) {
        const key = `wlc.wlans.${id}`;
        if (!/^(?:[1-9]|1[0-6])$/.test(id)) fail(key, "Choose a WLAN ID from 1 to 16.");
        if (!isObj(w)) { fail(key, "Enter an SSID and security setting."); continue; }
        wlanSettings(w, key, true);
        if (w.enabled !== undefined && typeof w.enabled !== "boolean") fail(`${key}.enabled`, "Enabled must be true or false.");
        for (const field of Object.keys(w)) if (!["ssid", "security", "vlan", "hidden", "enabled"].includes(field))
          fail(`${key}.${field}`, "Unknown WLAN setting.");
      }
    }
  }
  const hasRadio = nodeModelPorts(n).some(p => p.name === RADIO && p.media === "wireless");
  if (n.kind !== "host" && ["wifi", "wlan", "range", "pos"].some(k => n[k] !== undefined))
    return fail("kind", "Wireless settings are for hosts and access points.");
  if (n.wlan !== undefined && n.wifi !== undefined) fail("wifi", "Choose access point settings or station settings for this radio.");
  if (n.wlan !== undefined) {
    if (!hasRadio || (n.model && n.model !== "AP")) fail("wlan", "An access point needs an AP radio and an Ethernet port.");
    const w = n.wlan;
    if (!isObj(w)) fail("wlan", "Enter an SSID, channel and security setting.");
    else {
      wlanSettings(w, "wlan");
      if (!CHANNELS.includes(w.channel)) fail("wlan.channel", "Choose a channel from 1 to 11, 36, 40, 44 or 48.");
      if (w.standard !== undefined && !STANDARDS.includes(w.standard)) fail("wlan.standard", `Choose ${STANDARDS.join(", ")}.`);
      else if (w.standard !== undefined && CHANNELS.includes(w.channel) && !bandsOf(w.standard).includes(bandOf(w.channel)))
        fail("wlan.standard", `${w.standard} works at ${bandsOf(w.standard).join(" and ")} GHz: channel ${w.channel} is in the ${bandOf(w.channel)} GHz band.`);
      else if (w.width !== undefined && !(w.standard && widthsOf(w.standard, w.channel).includes(w.width)))
        fail("wlan.width", w.standard ? `${w.standard} on channel ${w.channel} can be ${widthsOf(w.standard, w.channel).join(", ")} MHz wide.` : "Choose a standard before a channel width.");
      for (const key of Object.keys(w)) if (!["ssid", "channel", "security", "hidden", "vlan", "standard", "width"].includes(key)) fail(`wlan.${key}`, "Unknown access point setting.");
    }
  }
  if (n.wifi !== undefined) {
    if (!hasRadio || ["AP", "LAP"].includes(n.model)) fail("wifi", "This station needs a wireless network interface.");
    if (!isObj(n.wifi)) fail("wifi", "Enter an SSID and an optional passphrase.");
    else {
      if (n.wifi.ssid !== undefined && n.wifi.ssid !== "" && !ssid(n.wifi.ssid)) fail("wifi.ssid", "An SSID must be 1 to 32 bytes.");
      if (n.wifi.psk !== undefined && typeof n.wifi.psk !== "string") fail("wifi.psk", "Enter the passphrase as text.");
      if (n.wifi.psk !== undefined && n.wifi.ssid === undefined) fail("wifi.ssid", "Enter an SSID to use a passphrase.");
      const profile = n.wifi.enterprise;
      if (profile !== undefined && (!n.wifi.ssid || n.wifi.psk !== undefined || !isObj(profile) ||
          Object.keys(profile).some(key => key !== "username" && key !== "password") ||
          !radiusText(profile.username, 253) || !radiusText(profile.password, 128)))
        fail("wifi.enterprise", "Enter an SSID, username and password for WPA2-Enterprise.");
      if (n.wifi.standard !== undefined && !STANDARDS.includes(n.wifi.standard)) fail("wifi.standard", `Choose ${STANDARDS.join(", ")}.`);
      for (const key of Object.keys(n.wifi)) if (!["ssid", "psk", "enterprise", "standard"].includes(key)) fail(`wifi.${key}`, "Unknown station setting.");
    }
  }
  if (hasRadio && n.media?.[RADIO] !== undefined) fail(`media.${RADIO}`, "The wireless interface has fixed media.");
  if (n.range !== undefined && !(Number.isFinite(n.range) && n.range > 0)) fail("range", "Range must be a positive number of metres.");
  if (n.pos !== undefined && !(Array.isArray(n.pos) && n.pos.length === 2 && n.pos.every(Number.isFinite))) fail("pos", "Enter two finite coordinates in metres.");
}

const IP_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const isIp = s => typeof s === "string" && IP_RE.test(s) && s.split(".").every(o => +o <= 255);
const isCidr = s => { if (typeof s !== "string") return false; const [ip, p, ...rest] = s.split("/");
  return !rest.length && isIp(ip) && /^\d{1,2}$/.test(p ?? "") && +p <= 32; };

// `ip link set NAME …` prefix-matches its keywords, so an interface named like the start of one ("a" →
// address, "b" → broadcast, "m" → mtu …) can't be built by the Linux validators. Warn early.
const IP_LINK_KEYWORDS = ["address", "broadcast", "mtu", "name", "netns", "master", "nomaster", "up", "down", "type",
  "dev", "group", "alias", "vf", "state", "arp", "multicast", "allmulticast", "promisc", "txqueuelen", "qlen", "link", "mode", "protodown", "xdp", "addrgenmode"];
const SUBIF_RE = /^([^.]+)\.(\d+)$/;
const ambiguousIfname = n => IP_LINK_KEYWORDS.find(k => k.startsWith(n));

const RA_KEYS = {noAutoconfig: v => v === true, suppress: v => typeof v === "boolean", prefix: v => isCidr6(v) && parseCidr6(v).prefix === 64, interval: v => typeof v === "number" && v >= 1, routerLifetime: v => Number.isInteger(v) && v >= 0 && v <= 9000,
  managed: v => typeof v === "boolean", other: v => typeof v === "boolean", autonomous: v => typeof v === "boolean",
  validLifetime: v => Number.isInteger(v) && v >= 0, preferredLifetime: v => Number.isInteger(v) && v >= 0};
/** Router advertisements and SLAAC (ipv6.js): ra {eth0: {prefix?: "2001:db8:1::/64", interval, routerLifetime, validLifetime, preferredLifetime}} on a router, slaac ["eth0"] on a host. */
function checkRa(n, p, err) {
  if (n.slaac !== undefined && (!Array.isArray(n.slaac) || !n.slaac.length || n.slaac.some(x => typeof x !== "string" || !x))) err(`${p}.slaac`, `node "${n.name}": slaac is a list of interface names like ["eth0"]`);
  else if (n.kind === "switch" && n.slaac?.some(x => !/^vlan[0-9]{1,4}$/.test(x) || +x.slice(4) < 1 || +x.slice(4) > 4094)) err(`${p}.slaac`, "Choose a VLAN interface for IPv6 autoconfiguration.");
  if (n.ipv6UnicastRouting !== undefined && typeof n.ipv6UnicastRouting !== "boolean") err(`${p}.ipv6UnicastRouting`, `node "${n.name}": ipv6UnicastRouting is true or false`);
  if (n.ra === undefined) return;
  if (!isObj(n.ra)) return err(`${p}.ra`, `node "${n.name}": ra maps an interface name to {"prefix": "2001:db8:1::/64"}`);
  for (const [ifn, r] of Object.entries(n.ra)) {
    const rp = `${p}.ra.${ifn}`;
    if (!isObj(r)) { err(rp, `node "${n.name}": ra.${ifn} must be an object like {"prefix": "2001:db8:1::/64"}`); continue; }
    // without "prefix" the advertisement carries the interface's own /64, and none is sent until it has one
    if (r.noAutoconfig && !r.prefix) err(rp, "Choose the prefix that hosts should skip.");
    if (r.prefix !== undefined && n.ipv6UnicastRouting === undefined && (!isObj(n.ifaces6) || !(ifn in n.ifaces6))) err(rp, `node "${n.name}": ra.${ifn}: the router needs an IPv6 address (ifaces6) on ${ifn}`);
    for (const [k, v] of Object.entries(r)) {
      if (!(k in RA_KEYS)) err(`${rp}.${k}`, `node "${n.name}": unknown router advertisement setting "${k}" (${Object.keys(RA_KEYS).join(", ")})`);
      else if (!RA_KEYS[k](v)) err(`${rp}.${k}`, `node "${n.name}": ra.${ifn}.${k} is not valid` + (k === "prefix" ? " (a /64 prefix, since hosts build 64-bit interface identifiers)" : ""));
    }
  }
}

function checkDhcp6Pools(n, p, err) {
  if (n.kind !== "router" || !isObj(n.dhcp6Pools)) return err(`${p}.dhcp6Pools`, "DHCPv6 pools are grouped by name, on a router");
  for (const [name, pool] of Object.entries(n.dhcp6Pools)) {
    const path = `${p}.dhcp6Pools.${name}`;
    if (!isObj(pool) || Object.keys(pool).some(k => !["prefix", "dns", "domain"].includes(k))) { err(path, "A pool has a prefix, a DNS server and a domain name"); continue; }
    if (pool.prefix !== undefined && !(isCidr6(pool.prefix) && parseCidr6(pool.prefix).prefix <= 112)) err(path, "Use an IPv6 network such as 2001:db8:1::/64 with a prefix length of /112 or less.");
    if (pool.dns !== undefined && !isIp6(pool.dns)) err(path, "The DNS server is an IPv6 address");
    if (pool.domain !== undefined && !(typeof pool.domain === "string" && /^[A-Za-z0-9][\w.-]*$/.test(pool.domain))) err(path, "The domain is a name like example.com");
  }
}

function checkDhcp6(n, p, err) {
  if (!isObj(n.dhcp6)) return err(`${p}.dhcp6`, "DHCPv6 settings must be grouped by interface");
  for (const [iface, cfg] of Object.entries(n.dhcp6)) {
    const path = `${p}.dhcp6.${iface}`;
    if (!isObj(cfg)) { err(path, "Expected DHCPv6 interface settings"); continue; }
    if (n.kind === "host" || n.kind === "server") {
      if (cfg.mode !== "client" || Object.keys(cfg).length !== 1) err(path, "Set mode to client");
      continue;
    }
    if (n.kind !== "router" || !["address", "information", "pool", "relay"].includes(cfg.mode)) {
      err(path, "Set DHCPv6 mode to address, information, pool or relay on a router"); continue;
    }
    if (cfg.mode === "pool") { if (typeof cfg.pool !== "string" || !cfg.pool || Object.keys(cfg).length !== 2) err(path, "Name the pool this interface serves"); continue; }
    if (cfg.mode === "relay") { if (!isIp6(cfg.destination) || Object.keys(cfg).some(k => !["mode", "destination", "out"].includes(k)) || (cfg.out !== undefined && typeof cfg.out !== "string")) err(path, "Set the IPv6 address of the DHCPv6 server to relay to"); continue; }
    const allowed = cfg.mode === "address" ? ["mode", "dns", "start", "end"] : ["mode", "dns"];
    if (Object.keys(cfg).some(k => !allowed.includes(k))) err(path, "Unexpected DHCPv6 server setting");
    if (!isIp6(cfg.dns)) err(path, "Set an IPv6 DNS server address");
    const local = n.ifaces6?.[iface];
    if (!isCidr6(local)) { err(path, "Give the DHCPv6 server interface an IPv6 address first"); continue; }
    if (cfg.mode === "information") continue;
    const net = parseCidr6(local);
    if (![cfg.start, cfg.end].every(x => isIp6(x) && inSubnet6(x, net.net, net.mask)) ||
        ip6ToInt(cfg.start) > ip6ToInt(cfg.end)) err(path, "Give an ordered address range within the interface prefix");
  }
}

/** linkLocal6 {eth0: "fe80::1"}: link-local addresses set by hand. */
function checkLinkLocal(n, p, err) {
  if (n.ipv6Enable !== undefined && !(Array.isArray(n.ipv6Enable) && n.ipv6Enable.every(x => typeof x === "string" && x)))
    err(`${p}.ipv6Enable`, `node "${n.name}": ipv6Enable is a list of interface names`);
  if (n.linkLocal6 === undefined) return;
  if (!isObj(n.linkLocal6)) return err(`${p}.linkLocal6`, `node "${n.name}": linkLocal6 must map interface name to a link-local address like "fe80::1"`);
  for (const [ifn, a] of Object.entries(n.linkLocal6))
    if (typeof a !== "string" || !isCidr6(`${a}/64`) || !isLinkLocal6(a)) err(`${p}.linkLocal6.${ifn}`, `node "${n.name}": "${a}" is not a link-local address like fe80::1`);
}

/** IPv6 (ipv6.js): ifaces6 {eth0: "2001:db8::1/64"}, routes6 [["dst/len", "via"]], gw6. */
function checkIpv6(n, p, err, warn) {
  checkLinkLocal(n, p, err);
  if (n.dad !== undefined && typeof n.dad !== "boolean") err(`${p}.dad`, `node "${n.name}": dad is true or false`);
  if (n.ifaces6 === undefined && n.routes6 === undefined && n.gw6 === undefined) return;
  if (n.ifaces6 !== undefined && !isObj(n.ifaces6)) return err(`${p}.ifaces6`, `node "${n.name}": ifaces6 must map interface name to "2001:db8::1/64"`);
  const nets = [];
  for (const [ifn, cidr] of Object.entries(n.ifaces6 || {})) {
    if (!isCidr6(cidr)) { err(`${p}.ifaces6.${ifn}`, `node "${n.name}": "${cidr}" is not an IPv6 address like 2001:db8::1/64`); continue; }
    nets.push({...parseCidr6(cidr), ifn});
  }
  // a link-local next hop only needs the interface to speak IPv6: an address typed in, or one it gets by itself
  const speaks = new Set([...nets.map(c => c.ifn), ...Object.keys(linkLocalsOf(n) || {}), ...(Array.isArray(n.slaac) ? n.slaac : []), ...Object.keys(isObj(n.dhcp6) ? n.dhcp6 : {}), ...Object.keys(isObj(n.ra) ? n.ra : {})]);
  const reachable = via => nets.some(c => inSubnet6(via, c.net, c.mask));
  if (n.gw6 !== undefined && n.gw6 !== null) {
    if (!isIp6(n.gw6)) err(`${p}.gw6`, `node "${n.name}": gateway "${n.gw6}" is not an IPv6 address`);
    else if (isLinkLocal6(n.gw6)) err(`${p}.gw6`, "A link-local gateway needs an interface in routes6");
    else if (!reachable(n.gw6)) (n.kind === "router" || (n.kind === "switch" && n.ipRouting) ? warn : err)(`${p}.gw6`, `node "${n.name}": gateway ${n.gw6} is not on any of its IPv6 prefixes`);
  }
  if (n.routes6 !== undefined) {
    if (!Array.isArray(n.routes6)) return err(`${p}.routes6`, `node "${n.name}": routes6 must be a list of ["prefix/len", "via"]`);
    n.routes6.forEach((r, j) => {
      const rp = `${p}.routes6[${j}]`;
      if (!Array.isArray(r) || r.length < 2 || r.length > 4) return err(rp, 'Use [prefix, via, distance?, interface?]');
      const [, via, distance, out] = r;
      if (r.length >= 3 && !(distance === null && r.length === 4) && !(Number.isInteger(distance) && distance >= 1 && distance <= 254))
        err(rp, "IPv6 route distance must be an integer from 1 to 254");
      if (r.length === 4 && !speaks.has(out) && !(n.kind === "router" && nodeModelPorts(n).some(port => port.name === out))) err(rp, isObj(n.ifaces) && Object.hasOwn(n.ifaces, out) ? `${out} has no IPv6 address` : `Unknown IPv6 interface "${out}"`);
      if (!isCidr6(r[0])) err(rp, `node "${n.name}": route destination "${r[0]}" is not like 2001:db8:2::/64`);
      // On a point-to-point line there is only one possible neighbor.
      if (via === null && MODELS[n.model]?.serialIPv6 && nodeModelPorts(n).some(port => port.name === out && port.media === "serial")) return;
      if (!isIp6(r[1])) err(rp, `node "${n.name}": route next hop "${r[1]}" is not an IPv6 address`);
      else if (isLinkLocal6(via)) {
        if (!out) err(rp, "A link-local next hop needs an exit interface");
      } else if (out && nets.some(c => c.ifn === out) && !nets.some(c => c.ifn === out && inSubnet6(via, c.net, c.mask)))   // a port with no address yet: the route waits
        err(rp, `Next hop ${via} is not on ${out}`);
      // A router looks a far next hop up in its other routes (and leaves the route out until one reaches it); a host cannot.
      else if (!(n.kind === "router" || (n.kind === "switch" && n.ipRouting)) && !reachable(r[1])) err(rp, `node "${n.name}": next hop ${r[1]} is not on any of its IPv6 prefixes`);
    });
  }
}

const OSPF_IF_KEYS = {
  authentication: v => ["null","simple","md5"].includes(v),
  authenticationKey: v => typeof v === "string" && /^[!-~]{1,8}$/.test(v),
  messageDigestYoungest: v => Number.isInteger(v) && v >= 1 && v <= 255,
  messageDigestKeys: v => isObj(v) && Object.entries(v).every(([id,k]) => /^[1-9]\d*$/.test(id) && +id <= 255 && typeof k === "string" && /^[!-~]{1,16}$/.test(k)),
  type: v => ["broadcast", "point-to-point"].includes(v), priority: v => Number.isInteger(v) && v >= 0 && v <= 255,
  cost: v => Number.isInteger(v) && v >= 1 && v <= 65535, hello: v => Number.isInteger(v) && v >= 1, dead: v => Number.isInteger(v) && v >= 1, retransmit: v => Number.isInteger(v) && v >= 1};
/** ospfInterfaces: `ip ospf` settings typed while the router runs no OSPF, or on an interface with no address yet. They are kept and nothing uses them. */
function checkOspfWaiting(n, p, err) {
  if (!isObj(n.ospfInterfaces) || !Object.values(n.ospfInterfaces).every(c => isObj(c) && Object.entries(c).every(([k, v]) => OSPF_IF_KEYS[k]?.(v))))
    err(`${p}.ospfInterfaces`, `node "${n.name}": ospfInterfaces maps interface names to {type, priority, cost, hello, dead, retransmit}`);
}
function checkPendingPools(pools, path, err) {
  const valid = {"default-router": isIp, "dns-server": isIp, option150: isIp, netmask: isIp,
    domain: v => typeof v === "string" && /^\S+$/.test(v), lease: v => Number.isInteger(v) && v > 0};
  if (!Array.isArray(pools)) return err(path, "List the unfinished DHCP pools in order.");
  for (const pool of pools) {
    if (!isObj(pool) || !Number.isInteger(pool.index) || pool.index < 0 || typeof pool.name !== "string" || !/^\S+$/.test(pool.name)
        || !isObj(pool.settings) || !Object.entries(pool.settings).every(([k,v]) => Object.hasOwn(valid,k) && valid[k](v)))
      err(path, "Check the name and settings of each unfinished DHCP pool.");
  }
}

function checkOspf(n, p, err, pending = false) {
  const o = n.ospf, names = Object.keys(isObj(n.ifaces) ? n.ifaces : {});
  if (pending) names.push(...nodeModelPorts(n).map(port => port.name));
  if (!isObj(o)) return err(`${p}.ospf`, `node "${n.name}": ospf must be an object like {"networks": ["10.0.0.0/8"]}`);
  for (const k of Object.keys(o)) if (!["routerId", "processId", "networks", "passive", "interfaces", "redistribute", "ranges", "defaultOriginate", "referenceBandwidth","maximumPaths","areas"].includes(k)) err(`${p}.ospf.${k}`, `node "${n.name}": unknown ospf key "${k}" (routerId, processId, networks, passive, interfaces, redistribute, ranges, defaultOriginate, referenceBandwidth)`);
  if (o.processId !== undefined && !(Number.isInteger(o.processId) && o.processId >= 1 && o.processId <= 65535)) err(`${p}.ospf.processId`, `node "${n.name}": processId is a whole number from 1 to 65535 (a label: a router runs one OSPF process)`);
  if (o.ranges !== undefined) {
    if (!Array.isArray(o.ranges)) err(`${p}.ospf.ranges`, `node "${n.name}": ospf.ranges is a list like [{"area": 1, "network": "10.1.0.0/16"}]`);
    else o.ranges.forEach((x, j) => {
      const q = `${p}.ospf.ranges[${j}]`;
      if (!isObj(x)) return err(q, `node "${n.name}": expected an object like {"area": 1, "network": "10.1.0.0/16"}`);
      for (const k of Object.keys(x)) if (!["area", "network", "notAdvertise"].includes(k)) err(`${q}.${k}`, `node "${n.name}": unknown key "${k}" (area, network, notAdvertise)`);
      if (x.area === undefined) err(`${q}.area`, `node "${n.name}": a range needs the area it summarizes`);
      if (typeof x.network !== "string" || !/^\d+\.\d+\.\d+\.\d+\/\d+$/.test(x.network)) err(`${q}.network`, `node "${n.name}": network must be a prefix like "10.1.0.0/16"`);
      if (x.notAdvertise !== undefined && typeof x.notAdvertise !== "boolean") err(`${q}.notAdvertise`, `node "${n.name}": notAdvertise is true or false`);
    });
  }
  if (o.redistribute !== undefined) {
    if (!Array.isArray(o.redistribute)) err(`${p}.ospf.redistribute`, `node "${n.name}": ospf.redistribute is a list like [{"source": "connected", "metric": 20, "metricType": 2}]`);
    else o.redistribute.forEach((x, j) => {
      const q = `${p}.ospf.redistribute[${j}]`;
      if (!isObj(x)) return err(q, `node "${n.name}": expected an object like {"source": "static"}`);
      for (const k of Object.keys(x)) if (!["source", "metric", "metricType"].includes(k)) err(`${q}.${k}`, `node "${n.name}": unknown key "${k}" (source, metric, metricType)`);
      if (!["connected", "static", "eigrp", "rip", "bgp"].includes(x.source)) err(`${q}.source`, `node "${n.name}": source must be "connected", "static", "eigrp", "rip" or "bgp"`);
      if (x.metric !== undefined && !(Number.isInteger(x.metric) && x.metric >= 0 && x.metric < 0xffffff)) err(`${q}.metric`, `node "${n.name}": metric ${JSON.stringify(x.metric)} is not a whole number from 0 to 16777214`);
      if (x.metricType !== undefined && ![1, 2].includes(x.metricType)) err(`${q}.metricType`, `node "${n.name}": metricType is 1 or 2`);
    });
  }
  if (o.defaultOriginate !== undefined && !["conditional", "always"].includes(o.defaultOriginate))
    err(p + ".ospf.defaultOriginate", 'OSPF defaultOriginate is "conditional" or "always"');
  if (o.maximumPaths !== undefined && !(Number.isInteger(o.maximumPaths) && o.maximumPaths >= 1 && o.maximumPaths <= 32)) err(p+".ospf.maximumPaths","Choose 1 to 32 paths");
  if (isObj(o.areas) && Object.entries(o.areas).some(([a, c]) => !a.split(".").some(Number) && c?.type === "stub")) err(p+".ospf.areas","Area 0 is the backbone: it cannot be a stub area");
  else if (o.areas !== undefined && (!isObj(o.areas) || Object.entries(o.areas).some(([a,c]) =>
    !(/^[0-9]+$/.test(a) && +a <= 4294967295 || /^\d+(\.\d+){3}$/.test(a) && a.split(".").every(v => +v <= 255)) ||
    !isObj(c) || Object.keys(c).some(k => !["type","noSummary","authentication"].includes(k)) ||
    c.type !== undefined && (c.type !== "stub" || !a.split(".").some(Number)) ||
    c.noSummary !== undefined && (typeof c.noSummary !== "boolean" || c.type !== "stub") ||
    c.authentication !== undefined && !["simple","md5"].includes(c.authentication)))) err(p+".ospf.areas","Check area number, stub type and authentication");
  if (o.referenceBandwidth !== undefined && !(Number.isInteger(o.referenceBandwidth) && o.referenceBandwidth >= 0 && o.referenceBandwidth <= 4294967))
    err(p + ".ospf.referenceBandwidth", "OSPF reference bandwidth must be 1 to 4294967 Mb/s (0 keeps a fixed cost of 10)");
  if (o.routerId !== undefined && !isIp(o.routerId)) err(`${p}.ospf.routerId`, `node "${n.name}": routerId "${o.routerId}" is not like 1.1.1.1`);
  if (!Array.isArray(o.networks) || (pending ? o.networks.length !== 0 : !o.networks.length)) err(`${p}.ospf.networks`, `node "${n.name}": ospf needs networks: interface names or prefixes like 10.0.0.0/8`);
  else o.networks.forEach((x, j) => {
    // an interface name or prefix (area 0), or {"network": ..., "area": "0.0.0.1" | 1}
    const nw = isObj(x) ? x.network : x, q = `${p}.ospf.networks[${j}]`;
    if (isObj(x)) {
      for (const k of Object.keys(x)) if (!["network", "area"].includes(k)) err(`${q}.${k}`, `node "${n.name}": unknown key "${k}" in a networks entry (network, area)`);
      if (x.area !== undefined && !(Number.isInteger(x.area) && x.area >= 0 && x.area <= 0xffffffff) && !(typeof x.area === "string" && (isIp(x.area) || /^\d+$/.test(x.area)))) err(`${q}.area`, `node "${n.name}": area ${JSON.stringify(x.area)} is not like 1 or 0.0.0.1`);
    }
    if (!(typeof nw === "string" && (isCidr(nw) || names.includes(nw) || nodeModelPorts(n).some(port => port.name === nw)))) err(q, `node "${n.name}": "${nw}" is neither one of its interfaces nor a prefix like 10.0.0.0/8`);
  });
  if (o.passive !== undefined && !(Array.isArray(o.passive) && o.passive.every(x => names.includes(x))))
    err(`${p}.ospf.passive`, `node "${n.name}": passive must list some of its interfaces (${names.join(", ")})`);
  if (o.interfaces !== undefined) {
    if (!isObj(o.interfaces)) return err(`${p}.ospf.interfaces`, `node "${n.name}": ospf.interfaces maps interface names to {type, priority, cost, hello, dead, retransmit}`);
    for (const [ifn, c] of Object.entries(o.interfaces)) {
      if (!names.includes(ifn)) err(`${p}.ospf.interfaces.${ifn}`, `node "${n.name}": ${ifn} is not one of its interfaces (${names.join(", ")})`);
      if (!isObj(c)) { err(`${p}.ospf.interfaces.${ifn}`, `node "${n.name}": ${ifn}: expected an object`); continue; }
      for (const [k, v] of Object.entries(c)) if (!OSPF_IF_KEYS[k]) err(`${p}.ospf.interfaces.${ifn}.${k}`, `node "${n.name}": unknown key "${k}" (${Object.keys(OSPF_IF_KEYS).join(", ")})`);
        else if (!OSPF_IF_KEYS[k](v)) err(`${p}.ospf.interfaces.${ifn}.${k}`, `node "${n.name}": ${ifn}: ${k === "authenticationKey" ? "an OSPF password is 1 to 8 characters, without spaces"
          : k === "messageDigestKeys" ? "an OSPF MD5 key has a number from 1 to 255 and a password of 1 to 16 characters, without spaces" : `bad ${k} ${JSON.stringify(v)}`}`);
      if (c.hello !== undefined && c.dead !== undefined && c.dead <= c.hello) err(`${p}.ospf.interfaces.${ifn}.dead`, `node "${n.name}": ${ifn}: dead (${c.dead}) must be longer than hello (${c.hello})`);
    }
  }
}

const posInt = v => Number.isInteger(v) && v >= 1;
function checkBgp(n, p, err) {
  const b = n.bgp;
  if (!isObj(b)) return err(`${p}.bgp`, `node "${n.name}": bgp must be an object like {"asn": 65001, "neighbors": [{"ip": "10.0.0.2", "remoteAs": 65002}]}`);
  for (const k of Object.keys(b)) if (!["asn", "routerId", "networks", "timers", "neighbors"].includes(k)) err(`${p}.bgp.${k}`, `node "${n.name}": unknown bgp key "${k}" (asn, routerId, networks, timers, neighbors)`);
  if (!Number.isInteger(b.asn) || b.asn < 1 || b.asn > 65535) err(`${p}.bgp.asn`, `node "${n.name}": bgp.asn must be a 16-bit AS number (1-65535)`);
  if (b.routerId !== undefined && !isIp(b.routerId)) err(`${p}.bgp.routerId`, `node "${n.name}": routerId "${b.routerId}" is not like 1.1.1.1`);
  if (b.networks !== undefined && (!Array.isArray(b.networks) || !b.networks.every(isCidr))) err(`${p}.bgp.networks`, `node "${n.name}": bgp.networks lists prefixes like 10.1.0.0/24`);
  const timers = (t, q) => { if (!isObj(t)) return err(q, `node "${n.name}": timers is an object {keepalive, hold, connect}`);
    for (const [k, v] of Object.entries(t)) if (!["keepalive", "hold", "connect"].includes(k)) err(`${q}.${k}`, `node "${n.name}": unknown timer "${k}" (keepalive, hold, connect)`); else if (!posInt(v)) err(`${q}.${k}`, `node "${n.name}": timer ${k} must be a whole number of seconds`);
    if (t.hold !== undefined && t.hold < 3) err(`${q}.hold`, `node "${n.name}": hold must be 0 or at least 3 seconds`); };
  if (b.timers !== undefined) timers(b.timers, `${p}.bgp.timers`);
  if (!Array.isArray(b.neighbors) || !b.neighbors.length) return err(`${p}.bgp.neighbors`, `node "${n.name}": bgp needs neighbors: [{"ip": "10.0.0.2", "remoteAs": 65002}]`);
  b.neighbors.forEach((x, j) => {
    const q = `${p}.bgp.neighbors[${j}]`;
    if (!isObj(x)) return err(q, `node "${n.name}": a neighbor is an object {ip, remoteAs}`);
    for (const k of Object.keys(x)) if (!["ip", "remoteAs", "localPref", "med", "nextHopSelf", "updateSource", "ebgpMultihop", "passive", "timers"].includes(k)) err(`${q}.${k}`, `node "${n.name}": unknown neighbor key "${k}" (ip, remoteAs, localPref, med, nextHopSelf, updateSource, ebgpMultihop, passive, timers)`);
    // the interface may have no address (yet): the session then waits for one
    const source = x.updateSource;
    if (source !== undefined && !(typeof source === "string" && (Object.hasOwn(n.ifaces || {}, source) || Object.hasOwn(n.ifaces6 || {}, source) || nodeModelPorts(n).some(m => m.name === source) || /^(?:Loopback|vlan|Tunnel|Dialer)\d+$|^[A-Za-z][\w/-]*\.\d+$/.test(source))))
      err(`${q}.updateSource`, "Choose an interface of this router for the BGP source");
    if (x.ebgpMultihop !== undefined && !(Number.isInteger(x.ebgpMultihop) && x.ebgpMultihop >= 1 && x.ebgpMultihop <= 255))
      err(`${q}.ebgpMultihop`, "Choose a hop limit from 1 to 255");
    if (x.passive !== undefined && typeof x.passive !== "boolean") err(`${q}.passive`, `node "${n.name}": passive is true or false`);
    if (!isIp(x.ip)) err(`${q}.ip`, `node "${n.name}": neighbor ip "${x.ip}" is not like 10.0.0.2`);
    if (!Number.isInteger(x.remoteAs) || x.remoteAs < 1 || x.remoteAs > 65535) err(`${q}.remoteAs`, `node "${n.name}": remoteAs must be a 16-bit AS number`);
    if (x.med !== undefined && !(Number.isInteger(x.med) && x.med >= 0)) err(`${q}.med`, `node "${n.name}": med must be a whole number of 0 or more`);
    if (x.localPref !== undefined && !Number.isInteger(x.localPref)) err(`${q}.localPref`, `node "${n.name}": localPref must be a whole number`);
    if (x.timers !== undefined) timers(x.timers, `${q}.timers`);
  });
}

const ACL_RULE_KEYS = ["seq", "action", "proto", "src", "dst", "sport", "dport", "icmpType", "icmpCode", "established", "log"];
const isAddrOrAny = x => x === "any" || (typeof x === "string" && (isIp(x) || isCidr(x)));
const isPortSpec = x => (Number.isInteger(x) && x >= 0 && x <= 65535) || (typeof x === "string" && /^\d+-\d+$/.test(x) && x.split("-").every(v => +v <= 65535) && +x.split("-")[0] <= +x.split("-")[1]);
function checkAcl(n, p, err, key = "acl") {
  const ipv6 = key === "acl6", icmp = ipv6 ? "icmp6" : "icmp";
  const a = n[key], names = [...new Set([...Object.keys(isObj(ipv6 ? n.ifaces6 : n.ifaces) ? (ipv6 ? n.ifaces6 : n.ifaces) : {}), ...Object.keys((ipv6 && linkLocalsOf(n)) || {})])];
  const validAddress = ipv6 ? x => x === "any" || isIp6(x) || isCidr6(x) : isAddrOrAny;
  if (!isObj(a)) return err(`${p}.${key}`, `node "${n.name}": acl must be an object like {"lists": {...}, "bind": {...}}`);
  const known = ["lists", "bind", ...(ipv6 ? [] : ["standard"])];   // standard: names of the lists made with `ip access-list standard`
  for (const k of Object.keys(a)) if (!known.includes(k)) err(`${p}.${key}.${k}`, `node "${n.name}": unknown acl key "${k}" (${known.join(", ")})`);
  if (!ipv6 && a.standard !== undefined && !(Array.isArray(a.standard) && a.standard.every(x => typeof x === "string"))) err(`${p}.${key}.standard`, `node "${n.name}": acl.standard is an array of list names`);
  const lists = isObj(a.lists) ? a.lists : {};
  if (a.lists !== undefined && !isObj(a.lists)) err(`${p}.${key}.lists`, `node "${n.name}": acl.lists maps a list name to an array of rules`);
  for (const [name, rules] of Object.entries(lists)) {
    const lp = `${p}.${key}.lists.${name}`;
    const numbered = !ipv6 && /^(?:[1-9]\d?|1\d\d)$/.test(name);
    if (!ipv6 && /^\d+$/.test(name) && !numbered) err(lp, "Numbered access lists run from 1 to 199");
    if (!Array.isArray(rules)) { err(lp, `node "${n.name}": list ${name} must be an array of rules`); continue; }
    if (rules.every(r => isObj(r)) && rules.some(r => r.seq !== undefined) && effectiveSeqs(rules) === null)
      err(lp, `node "${n.name}": ${name}: sequence numbers must be whole numbers from 1 to 2147483647 and increase down the list`);
    rules.forEach((r, j) => {
      const rp = `${lp}[${j}]`;
      if (!isObj(r)) return err(rp, `node "${n.name}": ${name}: a rule is an object like {"action": "permit", "proto": "tcp", "dport": 80}`);
      if (r.remark !== undefined) {
        if (ipv6 || typeof r.remark !== "string" || !r.remark.trim() || /[\r\n]/.test(r.remark) || Object.keys(r).some(k => k !== "remark" && k !== "seq"))
          err(rp, "An access list remark contains only one line of text");
        return;
      }
      const standard = numbered ? +name < 100 : Array.isArray(a.standard) && a.standard.includes(name);
      if (standard && Object.keys(r).some(k => !["seq", "action", "src", "log"].includes(k))) err(rp, "A standard access list matches the source address only");
      for (const k of Object.keys(r)) if (!ACL_RULE_KEYS.includes(k)) err(`${rp}.${k}`, `node "${n.name}": ${name}: unknown rule key "${k}" (${ACL_RULE_KEYS.join(", ")})`);
      if (!["permit", "deny"].includes(r.action)) err(`${rp}.action`, `node "${n.name}": ${name}: action is "permit" or "deny"`);
      const proto = r.proto ?? "ip";
      const protos = ["ip", icmp, "tcp", "udp", ...(ipv6 ? [] : ["gre", "esp"])];
      if (!protos.includes(proto)) err(`${rp}.proto`, `node "${n.name}": ${name}: proto is ${protos.slice(0, -1).join(", ")} or ${protos.at(-1)}`);
      for (const k of ["src", "dst"]) if (r[k] !== undefined && !validAddress(r[k])) err(`${rp}.${k}`, `node "${n.name}": ${name}: ${k} is "any", an address or a prefix like ${ipv6 ? "2001:db8::/64" : "10.0.0.0/24"}`);
      for (const k of ["sport", "dport"]) {
        if (r[k] !== undefined && !isPortSpec(r[k])) err(`${rp}.${k}`, `node "${n.name}": ${name}: ${k} is a port number or "lo-hi"`);
        if (r[k] !== undefined && !["tcp", "udp"].includes(proto)) err(`${rp}.${k}`, `node "${n.name}": ${name}: ${k} needs proto tcp or udp`);
      }
      if (r.icmpType !== undefined && (proto !== icmp || !Number.isInteger(r.icmpType) || r.icmpType < 0 || r.icmpType > 255)) err(`${rp}.icmpType`, `node "${n.name}": ${name}: icmpType is a number 0-255 and needs proto ${icmp}`);
      if (r.icmpCode !== undefined && (r.icmpType === undefined || !Number.isInteger(r.icmpCode) || r.icmpCode < 0 || r.icmpCode > 255)) err(`${rp}.icmpCode`, `node "${n.name}": ${name}: icmpCode is a number 0-255 and needs icmpType`);
      if (r.log !== undefined && typeof r.log !== "boolean") err(`${rp}.log`, `node "${n.name}": ${name}: log is true or false`);
      if (r.established !== undefined && (typeof r.established !== "boolean" || proto !== "tcp")) err(`${rp}.established`, `node "${n.name}": ${name}: established is true/false and needs proto tcp`);
    });
  }
  if (a.bind !== undefined) {
    if (n.kind !== "router" && !(n.kind === "switch" && names.length)) return err(`${p}.${key}.bind`, "interface access lists are available on routers and Layer 3 switches (on their routed ports and VLAN interfaces)");
    if (!isObj(a.bind)) return err(`${p}.${key}.bind`, `node "${n.name}": acl.bind maps interface names to {"in": list, "out": list}`);
    for (const [ifn, b] of Object.entries(a.bind)) {
      const bp = `${p}.${key}.bind.${ifn}`;
      if (!names.includes(ifn)) err(bp, `node "${n.name}": ${ifn} is not one of its interfaces (${names.join(", ")})`);
      if (!isObj(b)) { err(bp, `node "${n.name}": ${ifn}: expected {"in": list, "out": list}`); continue; }
      for (const [d, l] of Object.entries(b)) {
        if (!["in", "out"].includes(d)) err(`${bp}.${d}`, `node "${n.name}": ${ifn}: direction is "in" or "out"`);
        else if (typeof l !== "string" || !l) err(`${bp}.${d}`, `node "${n.name}": ${ifn} ${d}: expected a list name`);   // a list that does not exist (yet) permits everything
      }
    }
  }
}

const FW_RULE_KEYS = ["action", "proto", "src", "dst", "sport", "dport", "icmpType", "established"];
const FW_ZONE = /^[a-z][a-z0-9-]{0,31}$/;
/** firewall: {zones: {interface: zone}, stateful?, policy: [{from, to, rules}], ids?: {threshold, window, mode, blockTime}} (engine/src/firewall.js) */
function checkFirewall(n, p, err) {
  const f = n.firewall, fp = `${p}.firewall`;
  if (n.kind !== "router") return err(fp, `node "${n.name}": only a router can be a firewall`);
  if (!isObj(f)) return err(fp, `node "${n.name}": firewall must be an object like {"zones": {"GigabitEthernet0/0": "inside"}, "policy": [...]}`);
  for (const k of Object.keys(f)) if (!["zones", "stateful", "policy", "ids"].includes(k)) err(`${fp}.${k}`, `node "${n.name}": unknown firewall key "${k}" (zones, stateful, policy, ids)`);
  const names = new Set([...Object.keys(isObj(n.ifaces) ? n.ifaces : {}), ...nodeModelPorts(n).map(x => x.name)]);
  const used = new Set();
  if (f.zones !== undefined) {
    if (!isObj(f.zones)) err(`${fp}.zones`, `node "${n.name}": firewall.zones maps an interface to its zone name, like {"GigabitEthernet0/0": "inside"}`);
    else for (const [ifn, z] of Object.entries(f.zones)) {
      if (!names.has(ifn)) err(`${fp}.zones.${ifn}`, `node "${n.name}": ${ifn} is not one of its interfaces`);
      if (typeof z !== "string" || !FW_ZONE.test(z)) err(`${fp}.zones.${ifn}`, `node "${n.name}": a zone name is lower-case letters, digits and "-", starting with a letter`);
      else used.add(z);
    }
  }
  if (f.stateful !== undefined && typeof f.stateful !== "boolean") err(`${fp}.stateful`, `node "${n.name}": firewall.stateful is true or false`);
  if (f.policy !== undefined) {
    if (!Array.isArray(f.policy)) err(`${fp}.policy`, `node "${n.name}": firewall.policy is an array of {"from": zone, "to": zone, "rules": [...]}`);
    else {
      const seen = new Set();
      f.policy.forEach((g, i) => {
        const gp = `${fp}.policy[${i}]`;
        if (!isObj(g)) return err(gp, `node "${n.name}": a policy is {"from": zone, "to": zone, "rules": [...]}`);
        for (const k of Object.keys(g)) if (!["from", "to", "rules"].includes(k)) err(`${gp}.${k}`, `node "${n.name}": unknown policy key "${k}" (from, to, rules)`);
        for (const k of ["from", "to"]) if (typeof g[k] !== "string" || !used.has(g[k])) err(`${gp}.${k}`, `node "${n.name}": policy ${k} must be a zone that has an interface`);
        if (g.from === g.to) err(gp, `node "${n.name}": traffic inside one zone is always allowed: a policy needs two different zones`);
        if (seen.has(`${g.from}>${g.to}`)) err(gp, `node "${n.name}": there is already a policy from ${g.from} to ${g.to}`);
        seen.add(`${g.from}>${g.to}`);
        if (!Array.isArray(g.rules) || !g.rules.length) return err(`${gp}.rules`, `node "${n.name}": a policy lists at least one rule`);
        g.rules.forEach((r, j) => {
          const rp = `${gp}.rules[${j}]`;
          if (!isObj(r)) return err(rp, `node "${n.name}": a rule is an object like {"action": "permit", "proto": "tcp", "dport": 80}`);
          for (const k of Object.keys(r)) if (!FW_RULE_KEYS.includes(k)) err(`${rp}.${k}`, `node "${n.name}": unknown rule key "${k}" (${FW_RULE_KEYS.join(", ")})`);
          if (!["permit", "deny"].includes(r.action)) err(`${rp}.action`, `node "${n.name}": action is "permit" or "deny"`);
          const proto = r.proto ?? "ip";
          if (!["ip", "icmp", "tcp", "udp"].includes(proto)) err(`${rp}.proto`, `node "${n.name}": proto is ip, icmp, tcp or udp`);
          for (const k of ["src", "dst"]) if (r[k] !== undefined && !isAddrOrAny(r[k])) err(`${rp}.${k}`, `node "${n.name}": ${k} is "any", an address or a prefix like 10.0.0.0/24`);
          for (const k of ["sport", "dport"]) {
            if (r[k] !== undefined && !isPortSpec(r[k])) err(`${rp}.${k}`, `node "${n.name}": ${k} is a port number or "lo-hi"`);
            if (r[k] !== undefined && !["tcp", "udp"].includes(proto)) err(`${rp}.${k}`, `node "${n.name}": ${k} needs proto tcp or udp`);
          }
          if (r.icmpType !== undefined && (proto !== "icmp" || !Number.isInteger(r.icmpType) || r.icmpType < 0 || r.icmpType > 255)) err(`${rp}.icmpType`, `node "${n.name}": icmpType is a number 0-255 and needs proto icmp`);
          if (r.established !== undefined && (r.established !== true || proto !== "tcp")) err(`${rp}.established`, `node "${n.name}": established is true and needs proto tcp`);
        });
      });
    }
  }
  if (f.ids !== undefined) {
    const ip = `${fp}.ids`;
    if (!isObj(f.ids)) return err(ip, `node "${n.name}": firewall.ids is an object like {"threshold": 10, "window": 10, "mode": "alert"} (use {} for the defaults)`);
    for (const k of Object.keys(f.ids)) if (!["threshold", "window", "mode", "blockTime"].includes(k)) err(`${ip}.${k}`, `node "${n.name}": unknown ids key "${k}" (threshold, window, mode, blockTime)`);
    for (const [k, hi] of [["threshold", 10000], ["window", 3600], ["blockTime", 86400]]) if (f.ids[k] !== undefined && !(Number.isInteger(f.ids[k]) && f.ids[k] >= (k === "threshold" ? 2 : 1) && f.ids[k] <= hi)) err(`${ip}.${k}`, `node "${n.name}": ids.${k} is a whole number from ${k === "threshold" ? 2 : 1} to ${hi}`);
    if (f.ids.mode !== undefined && !["alert", "block"].includes(f.ids.mode)) err(`${ip}.mode`, `node "${n.name}": ids.mode is "alert" (log only) or "block" (also drop the source)`);
  }
}

const NAT_STATIC_KEYS = ["proto", "inside", "outside", "insidePort", "outsidePort"];
function checkNat(n, p, err, warn) {
  const a = n.nat, names = Object.keys(isObj(n.ifaces) ? n.ifaces : {});
  if (!isObj(a)) return err(`${p}.nat`, `node "${n.name}": nat must be an object like {"inside": ["eth0"], "outside": ["eth1"], "overload": true}`);
  if (a.timeouts !== undefined && (!isObj(a.timeouts) || Object.entries(a.timeouts).some(([k,v]) =>
    !["timeout","icmp","udp","tcp","dns","syn","finrst"].includes(k) || !Number.isInteger(v) || v < 1 || v > 2147483647)))
    err(p+".nat.timeouts","Choose an idle timeout from 1 to 2147483647 seconds");
  for (const k of Object.keys(a)) if (!["inside", "outside", "overload", "static", "pools", "dynamic", "timeouts"].includes(k)) err(`${p}.nat.${k}`, `node "${n.name}": unknown nat key "${k}" (inside, outside, overload, static, pools, dynamic)`);
  const ports = [...new Set([...names, ...nodeModelPorts(n).map(x => x.name)])];   // inside and outside may be set before the address
  for (const side of ["inside", "outside"]) {
    if (!Array.isArray(a[side]) || !a[side].every(x => ports.includes(x))) err(`${p}.nat.${side}`, `node "${n.name}": nat.${side} lists some of its interfaces (it may be empty) (${ports.join(", ")})`);
  }
  if (Array.isArray(a.inside) && Array.isArray(a.outside) && a.inside.some(x => a.outside.includes(x))) err(`${p}.nat`, `node "${n.name}": an interface cannot be both inside and outside`);
  const ov = a.overload;
  if (isObj(ov) && (ov.acl !== undefined || ov.interface !== undefined)) {
    // the list and the interface's address may come later: until then the rule translates nothing
    if (typeof ov.acl === "string" && !Object.hasOwn(n.acl?.lists || {}, ov.acl)) warn(p + ".nat.overload.acl", "Overload needs the name of a configured ACL");
    if (typeof ov.acl !== "string" || !ov.acl) err(p + ".nat.overload.acl", "Overload needs the name of an ACL");
    if (typeof ov.interface !== "string" || !ports.includes(ov.interface)) err(p + ".nat.overload.interface", "Overload needs one of the router's interfaces");
    if (Object.keys(ov).some(k => k !== "acl" && k !== "interface")) err(p + ".nat.overload", "Interface overload takes only acl and interface");
  } else if (ov !== undefined && ov !== true && !(isObj(ov) && Object.keys(ov).every(k => k === "src") && (ov.src === undefined || isAddrOrAny(ov.src)))) {
    err(p + ".nat.overload", 'Overload takes true, {"src": prefix}, or {"acl": name, "interface": port}');
  }
  // dynamic NAT (engine/src/nat.js): pools {NAME: {start, end, prefix}} and the rules that use them [{acl, pool, overload?}]
  if (a.pools !== undefined) {
    if (!isObj(a.pools)) err(`${p}.nat.pools`, `node "${n.name}": nat.pools maps a pool name to {"start": ip, "end": ip, "prefix": 24}`);
    else for (const [pn, pl] of Object.entries(a.pools)) {
      const pp = `${p}.nat.pools.${pn}`;
      if (!isObj(pl) || Object.keys(pl).some(k => !["start", "end", "prefix"].includes(k))) { err(pp, `node "${n.name}": a pool is {"start": ip, "end": ip, "prefix": 1-32}`); continue; }
      if (!(typeof pl.start === "string" && isIp(pl.start)) || !(typeof pl.end === "string" && isIp(pl.end))) { err(pp, `node "${n.name}": pool ${pn}: start and end are IPv4 addresses`); continue; }
      if (!(Number.isInteger(pl.prefix) && pl.prefix >= 1 && pl.prefix <= 32)) { err(`${pp}.prefix`, `node "${n.name}": pool ${pn}: prefix is 1-32`); continue; }
      const lo = ipToInt(pl.start), hi = ipToInt(pl.end);
      if (lo > hi) err(pp, `node "${n.name}": pool ${pn}: start is above end`);
      else if (hi - lo >= 65536) err(pp, `node "${n.name}": pool ${pn}: at most 65536 addresses`);
      else if (!inSubnet(pl.end, parseCidr(`${pl.start}/${pl.prefix}`).net, parseCidr(`${pl.start}/${pl.prefix}`).mask)) err(pp, `node "${n.name}": pool ${pn}: start and end are not in one /${pl.prefix} network`);
      else if (isObj(n.ifaces)) for (const [ifn, c] of [...Object.entries(n.ifaces), ...Object.entries(isObj(n.secondary) ? n.secondary : {}).flatMap(([x, l]) => Array.isArray(l) ? l.map(a => [x, a]) : [])]) if (typeof c === "string" && isCidr(c) && ipToInt(c.split("/")[0]) >= lo && ipToInt(c.split("/")[0]) <= hi) err(pp, `node "${n.name}": pool ${pn} contains the address of ${ifn}`);
    }
  }
  if (a.dynamic !== undefined) {
    if (!Array.isArray(a.dynamic)) err(`${p}.nat.dynamic`, `node "${n.name}": nat.dynamic is an array of {"acl": name, "pool": name, "overload": true}`);
    else a.dynamic.forEach((d, j) => {
      const dp = `${p}.nat.dynamic[${j}]`;
      if (!isObj(d) || Object.keys(d).some(k => !["acl", "pool", "overload"].includes(k))) return err(dp, `node "${n.name}": a dynamic rule is {"acl": name, "pool": name, "overload": true}`);
      // a list or pool that does not exist yet selects nothing
      if (typeof d.acl === "string" && !Object.hasOwn(n.acl?.lists || {}, d.acl)) warn(`${dp}.acl`, `node "${n.name}": the dynamic rule needs the name of a configured access list`);
      if (typeof d.pool === "string" && !(isObj(a.pools) && Object.hasOwn(a.pools, d.pool))) warn(`${dp}.pool`, `node "${n.name}": the dynamic rule needs the name of a pool in nat.pools`);
      if (typeof d.acl !== "string" || !d.acl) err(`${dp}.acl`, `node "${n.name}": the dynamic rule needs the name of an access list`);
      if (typeof d.pool !== "string" || !d.pool) err(`${dp}.pool`, `node "${n.name}": the dynamic rule needs the name of a pool`);
      if (d.overload !== undefined && typeof d.overload !== "boolean") err(`${dp}.overload`, `node "${n.name}": overload is true or false`);
    });
  }
  if (a.static !== undefined) {
    if (!Array.isArray(a.static)) return err(`${p}.nat.static`, `node "${n.name}": nat.static is an array of {"inside": ip, "outside": ip}`);
    a.static.forEach((s, j) => {
      const sp = `${p}.nat.static[${j}]`;
      if (!isObj(s)) return err(sp, `node "${n.name}": a static entry is an object like {"inside": "10.1.0.10", "outside": "203.0.113.10"}`);
      for (const k of Object.keys(s)) if (!NAT_STATIC_KEYS.includes(k)) err(`${sp}.${k}`, `node "${n.name}": unknown static key "${k}" (${NAT_STATIC_KEYS.join(", ")})`);
      for (const k of ["inside", "outside"]) if (!(typeof s[k] === "string" && isIp(s[k]))) err(`${sp}.${k}`, `node "${n.name}": static ${k} is an IPv4 address`);
      if (s.proto !== undefined && !["tcp", "udp"].includes(s.proto)) err(`${sp}.proto`, `node "${n.name}": static proto is tcp or udp (leave it out for 1:1)`);
      for (const k of ["insidePort", "outsidePort"]) {
        if (s[k] !== undefined && !(Number.isInteger(s[k]) && s[k] > 0 && s[k] <= 65535)) err(`${sp}.${k}`, `node "${n.name}": ${k} is a port number`);
        if (s[k] !== undefined && s.proto === undefined) err(`${sp}.${k}`, `node "${n.name}": ${k} needs proto tcp or udp`);
      }
      if ((s.insidePort === undefined) !== (s.outsidePort === undefined)) err(sp, `node "${n.name}": give both insidePort and outsidePort, or neither`);
    });
  }
}

function checkCdp(n, p, err) {
  const c = n.cdp;
  if (typeof c === "boolean") return;
  if (!isObj(c)) return err(`${p}.cdp`, `node "${n.name}": cdp is true, false, or an object like {"timer": 60, "holdtime": 180, "disabled": ["g0/1"]}`);
  for (const k of Object.keys(c)) if (!["timer", "holdtime", "disabled"].includes(k)) err(`${p}.cdp.${k}`, `node "${n.name}": unknown cdp key "${k}" (timer, holdtime, disabled)`);
  if (c.timer !== undefined && !(Number.isInteger(c.timer) && c.timer >= 5 && c.timer <= 254)) err(`${p}.cdp.timer`, `node "${n.name}": the CDP timer is whole seconds, 5 to 254`);
  if (c.holdtime !== undefined && !(Number.isInteger(c.holdtime) && c.holdtime >= 10 && c.holdtime <= 255)) err(`${p}.cdp.holdtime`, `node "${n.name}": the CDP holdtime is whole seconds, 10 to 255`);
  if (c.disabled !== undefined && !(Array.isArray(c.disabled) && c.disabled.every(x => typeof x === "string"))) err(`${p}.cdp.disabled`, `node "${n.name}": disabled is a list of interface names`);
}

function checkLldp(n, p, err) {
  const l = n.lldp;
  if (!isObj(l)) return err(`${p}.lldp`, `node "${n.name}": lldp must be an object like {} or {"txInterval": 30, "holdMultiplier": 4}`);
  for (const k of Object.keys(l)) if (!["txInterval", "holdMultiplier", "description"].includes(k)) err(`${p}.lldp.${k}`, `node "${n.name}": unknown lldp key "${k}" (txInterval, holdMultiplier, description)`);
  if (l.txInterval !== undefined && !(Number.isInteger(l.txInterval) && l.txInterval >= 1 && l.txInterval <= 3600)) err(`${p}.lldp.txInterval`, `node "${n.name}": txInterval is whole seconds, 1 to 3600`);
  if (l.holdMultiplier !== undefined && !(Number.isInteger(l.holdMultiplier) && l.holdMultiplier >= 1 && l.holdMultiplier <= 100)) err(`${p}.lldp.holdMultiplier`, `node "${n.name}": holdMultiplier is a whole number, 1 to 100`);
  if (l.description !== undefined && typeof l.description !== "string") err(`${p}.lldp.description`, `node "${n.name}": description is text`);
}
const VRRP_KEYS = ["iface", "vrid", "ip", "priority", "interval", "preempt", "virtualMac"];
function checkVrrp(n, p, err, pending = false) {
  const v = n.vrrp, names = Object.keys(isObj(n.ifaces) ? n.ifaces : {});
  if (!Array.isArray(v)) return err(`${p}.vrrp`, `node "${n.name}": vrrp is a list of groups like [{"iface": "eth0", "vrid": 1, "ip": "10.0.0.254", "priority": 100}]`);
  const seen = new Set();
  v.forEach((g, j) => {
    const q = `${p}.vrrp[${j}]`;
    if (!isObj(g)) return err(q, `node "${n.name}": a vrrp group is an object`);
    for (const k of Object.keys(g)) if (!VRRP_KEYS.includes(k)) err(`${q}.${k}`, `node "${n.name}": unknown vrrp key "${k}" (${VRRP_KEYS.join(", ")})`);
    if (!names.includes(g.iface)) err(`${q}.iface`, `node "${n.name}": vrrp iface must be one of its interfaces (${names.join(", ")})`);
    if (!(Number.isInteger(g.vrid) && g.vrid >= 1 && g.vrid <= 255)) err(`${q}.vrid`, `node "${n.name}": vrid is a whole number from 1 to 255`);
    if (seen.has(`${g.iface}/${g.vrid}`)) err(`${q}.vrid`, `node "${n.name}": vrid ${g.vrid} is used twice on ${g.iface}`);
    seen.add(`${g.iface}/${g.vrid}`);
    const own = isObj(n.ifaces) && typeof n.ifaces[g.iface] === "string" && isCidr(n.ifaces[g.iface]) ? parseCidr(n.ifaces[g.iface]) : null;
    if (pending) { if (g.ip !== undefined) err(q, "A waiting group has no virtual address."); }
    else if (!isIp(g.ip)) err(`${q}.ip`, `node "${n.name}": ip is the shared virtual address, like "10.0.0.254"`);
    else if (own && !inSubnet(g.ip, own.net, own.mask)) err(`${q}.ip`, `node "${n.name}": ${g.ip} is not in the subnet of ${g.iface} (${n.ifaces[g.iface]})`);
    else if (own && g.ip === own.ip && g.priority !== 255 && g.priority !== undefined) err(`${q}.ip`, `node "${n.name}": ${g.ip} is the address of ${g.iface} itself; only priority 255 may own it`);
    if (g.priority !== undefined && !(Number.isInteger(g.priority) && g.priority >= 1 && g.priority <= 255)) err(`${q}.priority`, `node "${n.name}": priority is a whole number from 1 to 255`);
    if (g.interval !== undefined && !(typeof g.interval === "number" && g.interval > 0 && g.interval <= 40)) err(`${q}.interval`, `node "${n.name}": interval is seconds, more than 0 and at most 40`);
    for (const k of ["preempt", "virtualMac"]) if (g[k] !== undefined && typeof g[k] !== "boolean") err(`${q}.${k}`, `node "${n.name}": ${k} is true or false`);
  });
}
/** Further addresses of router and Layer 3 switch interfaces: `secondary` {"eth0": ["10.1.2.1/24"]}. Returns the ones that are in use. */
function checkSecondary(n, p, err) {
  const used = [], v = n.secondary, fail = (key, message) => err(`${p}.secondary${key}`, `node "${n.name}": ${message}`);
  if (n.kind !== "router" && n.kind !== "switch") return used;   // the unknown key is reported for other devices
  if (!isObj(v)) { fail("", `secondary maps an interface name to a list like ["10.1.2.1/24"]`); return used; }
  const taken = Object.entries(isObj(n.ifaces) ? n.ifaces : {}).filter(([, c]) => typeof c === "string" && isCidr(c)).map(([name, c]) => ({name, ...parseCidr(c)}));
  for (const [name, list] of Object.entries(v)) {
    const key = `.${name}`, first = isObj(n.ifaces) ? n.ifaces[name] : undefined;
    if (first === undefined) { fail(key, `${name} is not one of its IP interfaces: list it in ifaces, with its first address`); continue; }
    if (/^(?:Loopback|Tunnel|Dialer)\d+$/.test(name) || isObj(n.tunnels) && name in n.tunnels) { fail(key, `${name}: further addresses are not modeled on loopback, tunnel or dialer interfaces`); continue; }
    if (first === "dhcp" || first === "negotiated") { fail(key, `${name}: an interface that gets its address by ${first === "dhcp" ? "DHCP" : "negotiation"} takes no further addresses`); continue; }
    if (!Array.isArray(list) || !list.length) { fail(key, `the further addresses of ${name} are a list like ["10.1.2.1/24"]`); continue; }
    for (const cidr of list) {
      if (typeof cidr !== "string" || !isCidr(cidr)) { fail(key, `"${cidr}" is not an address like 10.0.0.1/24`); continue; }
      const a = parseCidr(cidr), host = ipToInt(a.ip);
      if (a.prefix < 31 && (host === a.net || host === ((a.net | ~a.mask) >>> 0))) { fail(key, `${cidr} is the network itself or its broadcast address, not an interface address`); continue; }
      const other = taken.find(b => { const common = Math.min(a.mask, b.mask); return ((host & common) >>> 0) === ((b.net & common) >>> 0); });
      if (other) { fail(key, `${cidr} on ${name} overlaps ${other.cidr} on ${other.name}`); continue; }
      taken.push({name, ...a});
      if (typeof first === "string") used.push(a);
    }
  }
  return used;
}
const HSRP_KEYS = ["iface", "group", "ip", "version", "priority", "preempt", "preemptDelay", "hello", "hold", "track", "name"];
function checkHsrp(n, p, err, pending = false) {
  const key = pending ? "pendingHsrp" : "hsrp";
  const v = n[key], names = Object.keys(isObj(n.ifaces) ? n.ifaces : {});
  if (pending && !Array.isArray(v)) return err(`${p}.${key}`, "Expected a list of unfinished standby groups");
  if (!Array.isArray(v)) return err(`${p}.hsrp`, `node "${n.name}": hsrp is a list of groups like [{"iface": "eth0", "group": 1, "ip": "10.0.0.254", "priority": 110, "preempt": true}]`);
  const seen = new Set();
  v.forEach((g, j) => {
    const q = `${p}.${key}[${j}]`;
    if (!isObj(g)) return err(q, `node "${n.name}": an hsrp group is an object`);
    for (const k of Object.keys(g)) if (!HSRP_KEYS.includes(k)) err(`${q}.${k}`, `node "${n.name}": unknown hsrp key "${k}" (${HSRP_KEYS.join(", ")})`);
    if (pending) {
      if (typeof g.iface !== "string" || !(names.includes(g.iface) || n.ifaces6?.[g.iface] || n.ipv6Enable?.includes(g.iface) || n.linkLocal6?.[g.iface] || n.slaac?.includes(g.iface))) err(q, "Choose an existing interface");
      if (g.ip !== undefined) err(q, "An unfinished standby group cannot have a virtual address");
      if (g.group === undefined && g.version === 2 && Object.keys(g).length === 2) return;
    } else if (!names.includes(g.iface)) err(`${q}.iface`, `node "${n.name}": hsrp iface must be one of its interfaces (${names.join(", ")})`);
    if (g.version !== undefined && g.version !== 1 && g.version !== 2) err(`${q}.version`, `node "${n.name}": version is 1 or 2`);
    const top = g.version === 2 ? 4095 : 255;
    if (!(Number.isInteger(g.group) && g.group >= 0 && g.group <= top)) err(`${q}.group`, `node "${n.name}": group is a whole number from 0 to ${top} (version ${g.version === 2 ? 2 : 1})`);
    if (seen.has(`${g.iface}/${g.group}`)) err(`${q}.group`, `node "${n.name}": group ${g.group} is used twice on ${g.iface}`);
    seen.add(`${g.iface}/${g.group}`);
    const own = !pending && isObj(n.ifaces) && typeof n.ifaces[g.iface] === "string" && isCidr(n.ifaces[g.iface]) ? parseCidr(n.ifaces[g.iface]) : null;
    if (!pending && !isIp(g.ip)) err(`${q}.ip`, `node "${n.name}": ip is the shared virtual address, like "10.0.0.254"`);
    else if (own && !inSubnet(g.ip, own.net, own.mask)) err(`${q}.ip`, `node "${n.name}": ${g.ip} is not in the subnet of ${g.iface} (${n.ifaces[g.iface]})`);
    else if (own && g.ip === own.ip) err(`${q}.ip`, `node "${n.name}": ${g.ip} is the address of ${g.iface} itself; the virtual address must be a different one`);
    if (g.priority !== undefined && !(Number.isInteger(g.priority) && g.priority >= 0 && g.priority <= 255)) err(`${q}.priority`, `node "${n.name}": priority is a whole number from 0 to 255`);
    if (g.hello !== undefined && !(typeof g.hello === "number" && g.hello > 0 && g.hello <= 254)) err(`${q}.hello`, `node "${n.name}": hello is seconds, more than 0 and at most 254`);
    if (g.hold !== undefined && !(typeof g.hold === "number" && g.hold > 0 && g.hold <= 255)) err(`${q}.hold`, `node "${n.name}": hold is seconds, more than 0 and at most 255`);
    if (typeof (g.hello ?? 3) === "number" && typeof (g.hold ?? 10) === "number" && (g.hold ?? 10) <= (g.hello ?? 3)) err(`${q}.hold`, `node "${n.name}": hold must be longer than hello`);
    if (g.preempt !== undefined && typeof g.preempt !== "boolean") err(`${q}.preempt`, `node "${n.name}": preempt is true or false`);
    if (g.preemptDelay !== undefined && !(typeof g.preemptDelay === "number" && g.preemptDelay >= 0 && g.preemptDelay <= 3600)) err(`${q}.preemptDelay`, `node "${n.name}": preemptDelay is seconds, 0 to 3600`);
    if (g.name !== undefined && (typeof g.name !== "string" || !g.name)) err(`${q}.name`, `node "${n.name}": name is a non-empty string`);
    if (g.track !== undefined) {
      if (!Array.isArray(g.track)) err(`${q}.track`, `node "${n.name}": track is a list like [{"iface": "eth1", "decrement": 10}]`);
      else g.track.forEach((t, k) => {
        if (!isObj(t) || typeof t.iface !== "string" || !t.iface) err(`${q}.track[${k}].iface`, `node "${n.name}": a tracked interface is an interface name like "eth1"`);
        else if (t.decrement !== undefined && !(Number.isInteger(t.decrement) && t.decrement >= 1 && t.decrement <= 255)) err(`${q}.track[${k}].decrement`, `node "${n.name}": decrement is a whole number from 1 to 255`);
      });
    }
  });
}
function checkRipng(n, p, err) {
  const r = n.ripng, names = Object.keys(isObj(n.ifaces6) ? n.ifaces6 : {});
  if (!isObj(r)) return err(`${p}.ripng`, `node "${n.name}": ripng must be an object like {"networks": ["eth0"]}`);
  if (!Array.isArray(r.networks) || !r.networks.length) err(`${p}.ripng.networks`, `node "${n.name}": ripng needs networks: interface names or prefixes like 2001:db8::/32`);
  else r.networks.forEach((x, j) => { if (!(isCidr6(x) || names.includes(x))) err(`${p}.ripng.networks[${j}]`, `node "${n.name}": "${x}" is neither one of its IPv6 interfaces nor a prefix like 2001:db8::/32`); });
  if (r.passive !== undefined && !(Array.isArray(r.passive) && r.passive.every(x => names.includes(x))))
    err(`${p}.ripng.passive`, `node "${n.name}": passive must list some of its IPv6 interfaces (${names.join(", ")})`);
  if (r.splitHorizon !== undefined && !["simple", "poisoned", "off"].includes(r.splitHorizon))
    err(`${p}.ripng.splitHorizon`, `node "${n.name}": splitHorizon is "simple", "poisoned" or "off"`);
  if (r.timers !== undefined) {
    if (!isObj(r.timers)) err(`${p}.ripng.timers`, `node "${n.name}": timers is {update, timeout, garbage, holdoff} in seconds`);
    else for (const [k, v] of Object.entries(r.timers)) {
      if (!["update", "timeout", "garbage", "holdoff"].includes(k)) err(`${p}.ripng.timers.${k}`, `node "${n.name}": unknown RIPng timer "${k}" (update, timeout, garbage, holdoff)`);
      else if (!(typeof v === "number" && (k === "holdoff" ? v >= 0 : v > 0))) err(`${p}.ripng.timers.${k}`, `node "${n.name}": ${k} must be a number of seconds`);
    }
  }
  if (r.triggered !== undefined && typeof r.triggered !== "boolean") err(`${p}.ripng.triggered`, `node "${n.name}": triggered is true or false`);
}
function checkEigrp(n, p, err) {
  const e = n.eigrp, names = Object.keys(isObj(n.ifaces) ? n.ifaces : {});
  if (!isObj(e)) return err(`${p}.eigrp`, `node "${n.name}": eigrp must be an object like {"asn": 1, "networks": [{"network": "10.0.0.0", "wildcard": "0.0.0.255"}]}`);
  for (const k of Object.keys(e)) if (!["asn", "routerId", "networks", "passive", "passiveDefault", "noPassive", "k", "autoSummary", "variance", "maximumPaths", "interfaces", "mode", "name", "redistribute", "defaultMetric"].includes(k)) err(`${p}.eigrp.${k}`, `node "${n.name}": unknown eigrp key "${k}" (asn, routerId, networks, passive, passiveDefault, noPassive, k, autoSummary, variance, maximumPaths, interfaces, mode, name, redistribute, defaultMetric)`);
  if (!Number.isInteger(e.asn) || e.asn < 1 || e.asn > 65535) err(`${p}.eigrp.asn`, `node "${n.name}": eigrp.asn is an AS number from 1 to 65535`);
  if (e.routerId !== undefined && !isIp(e.routerId)) err(`${p}.eigrp.routerId`, `node "${n.name}": routerId "${e.routerId}" is not like 1.1.1.1`);
  if (!Array.isArray(e.networks) || !e.networks.length) err(`${p}.eigrp.networks`, `node "${n.name}": eigrp needs networks: [{"network": "10.0.0.0", "wildcard": "0.0.0.255"}]`);
  else e.networks.forEach((x, j) => {
    const q = `${p}.eigrp.networks[${j}]`;
    if (typeof x === "string") { if (!(isCidr(x) || names.includes(x))) err(q, `node "${n.name}": "${x}" is neither one of its interfaces nor a prefix like 10.0.0.0/24`); }
    else if (!isObj(x) || !isIp(x.network) || (x.wildcard !== undefined && !isIp(x.wildcard))) err(q, `node "${n.name}": a network is {"network": "10.0.0.0", "wildcard": "0.0.0.255"} (wildcard optional)`);
  });
  for (const k of ["passive", "noPassive"]) if (e[k] !== undefined && (!Array.isArray(e[k]) || !e[k].every(x => names.includes(x)))) err(`${p}.eigrp.${k}`, `node "${n.name}": ${k} lists some of its interfaces (${names.join(", ")})`);
  if (e.k !== undefined && !(Array.isArray(e.k) && e.k.length === 5 && e.k.every(x => Number.isInteger(x) && x >= 0 && x <= 255))) err(`${p}.eigrp.k`, `node "${n.name}": k is five whole numbers, K1 to K5, like [1, 0, 1, 0, 0]`);
  if (e.autoSummary !== undefined && typeof e.autoSummary !== "boolean") err(`${p}.eigrp.autoSummary`, `node "${n.name}": autoSummary is true or false`);
  if (e.variance !== undefined && !(Number.isInteger(e.variance) && e.variance >= 1 && e.variance <= 128)) err(`${p}.eigrp.variance`, `node "${n.name}": variance is a whole number from 1 to 128`);
  if (e.maximumPaths !== undefined && !(Number.isInteger(e.maximumPaths) && e.maximumPaths >= 1 && e.maximumPaths <= 32)) err(`${p}.eigrp.maximumPaths`, `node "${n.name}": maximumPaths is a whole number from 1 to 32`);
  if (e.mode !== undefined && e.mode !== "named") err(`${p}.eigrp.mode`, `node "${n.name}": mode is "named" (leave it out for classic mode)`);
  if (e.name !== undefined && (typeof e.name !== "string" || !e.name)) err(`${p}.eigrp.name`, `node "${n.name}": name is the instance name of a named-mode configuration`);
  if ((e.mode === "named") !== (e.name !== undefined)) err(`${p}.eigrp.name`, `node "${n.name}": mode "named" and a name go together`);
  const metric5 = (m, q) => { if (!(Array.isArray(m) && m.length === 5 && m.every(x => Number.isInteger(x) && x >= 0) && m[0] >= 1 && m[1] >= 1)) err(q, `node "${n.name}": a metric is five whole numbers: bandwidth in kbit/s, delay in tens of microseconds, reliability, load, MTU`); };
  if (e.defaultMetric !== undefined) metric5(e.defaultMetric, `${p}.eigrp.defaultMetric`);
  if (e.redistribute !== undefined) {
    if (!Array.isArray(e.redistribute)) err(`${p}.eigrp.redistribute`, `node "${n.name}": eigrp.redistribute is a list like [{"source": "static", "metric": [10000, 100, 255, 1, 1500]}]`);
    else e.redistribute.forEach((x, j) => {
      const q = `${p}.eigrp.redistribute[${j}]`;
      if (!isObj(x)) return err(q, `node "${n.name}": expected an object like {"source": "static"}`);
      for (const k of Object.keys(x)) if (!["source", "metric"].includes(k)) err(`${q}.${k}`, `node "${n.name}": unknown key "${k}" (source, metric)`);
      if (!["connected", "static", "ospf", "rip", "bgp"].includes(x.source)) err(`${q}.source`, `node "${n.name}": source is connected, static, ospf, rip or bgp`);
      if (x.metric !== undefined) metric5(x.metric, `${q}.metric`);
      else if (e.defaultMetric === undefined) err(`${q}.metric`, `node "${n.name}": give this source a metric or set defaultMetric: a route with no metric to start from is not redistributed`);
    });
  }
  if (e.interfaces !== undefined) {
    if (!isObj(e.interfaces)) err(`${p}.eigrp.interfaces`, `node "${n.name}": interfaces is {ifname: {hello, hold, bandwidth, delay}}`);
    else for (const [k, o] of Object.entries(e.interfaces)) {
      if (!names.includes(k)) err(`${p}.eigrp.interfaces.${k}`, `node "${n.name}": "${k}" is not one of its interfaces`);
      else if (!isObj(o)) err(`${p}.eigrp.interfaces.${k}`, `node "${n.name}": ${k} settings are an object`);
      else for (const [kk, v] of Object.entries(o)) if (!["hello", "hold", "bandwidth", "delay"].includes(kk)) err(`${p}.eigrp.interfaces.${k}.${kk}`, `node "${n.name}": unknown eigrp interface key "${kk}" (hello, hold, bandwidth, delay)`);
        else if (!(Number.isInteger(v) && v >= 1)) err(`${p}.eigrp.interfaces.${k}.${kk}`, `node "${n.name}": ${kk} is a whole number (bandwidth in kbit/s, delay in microseconds)`);
    }
  }
}
function checkOspf6(n, p, err) {
  const o = n.ospf6, names = [...new Set([...Object.keys(isObj(n.ifaces6) ? n.ifaces6 : {}), ...Object.keys(linkLocalsOf(n) || {})])];   // a link-local address is enough
  if (!isObj(o)) return err(`${p}.ospf6`, `node "${n.name}": ospf6 must be an object like {"routerId": "1.1.1.1", "interfaces": {"eth0": {}}}`);
  for (const k of Object.keys(o)) if (!["routerId", "processId", "defaultOriginate", "interfaces"].includes(k)) err(`${p}.ospf6.${k}`, `node "${n.name}": unknown ospf6 key "${k}" (routerId, processId, defaultOriginate, interfaces)`);
  if (o.processId !== undefined && !(Number.isInteger(o.processId) && o.processId >= 1 && o.processId <= 65535)) err(`${p}.ospf6.processId`, `node "${n.name}": ospf6 processId is a whole number from 1 to 65535`);
  if (o.routerId != null && !isIp(o.routerId)) err(`${p}.ospf6.routerId`, `node "${n.name}": ospf6 routerId is like 1.1.1.1 (an IPv4-style number, even on an IPv6-only router)`);
  if (!isObj(o.interfaces) || !Object.keys(o.interfaces).length) return err(`${p}.ospf6.interfaces`, `node "${n.name}": ospf6.interfaces maps IPv6 interface names to {passive, priority, cost, hello, dead, retransmit}`);
  const KEYS = {passive: v => typeof v === "boolean", priority: v => Number.isInteger(v) && v >= 0 && v <= 255, cost: v => Number.isInteger(v) && v >= 1 && v <= 65535,
    hello: v => Number.isInteger(v) && v >= 1, dead: v => Number.isInteger(v) && v >= 1, retransmit: v => Number.isInteger(v) && v >= 1};
  for (const [ifn, c] of Object.entries(o.interfaces)) {
    if (!names.includes(ifn)) { err(`${p}.ospf6.interfaces.${ifn}`, `node "${n.name}": ${ifn} is not one of its IPv6 interfaces (${names.join(", ")})`); continue; }
    if (!isObj(c)) { err(`${p}.ospf6.interfaces.${ifn}`, `node "${n.name}": ${ifn}: expected an object`); continue; }
    for (const [k, v] of Object.entries(c)) if (!KEYS[k]) err(`${p}.ospf6.interfaces.${ifn}.${k}`, `node "${n.name}": unknown key "${k}" (${Object.keys(KEYS).join(", ")})`);
      else if (!KEYS[k](v)) err(`${p}.ospf6.interfaces.${ifn}.${k}`, `node "${n.name}": ${ifn}: bad ${k} ${JSON.stringify(v)}`);
    if (c.hello !== undefined && c.dead !== undefined && c.dead <= c.hello) err(`${p}.ospf6.interfaces.${ifn}.dead`, `node "${n.name}": ${ifn}: dead must be larger than hello`);
  }
}
/** An OSPFv3 process no interface uses yet: what was typed under `ipv6 router ospf`. */
function checkPendingOspf6(n, p, err) {
  const o = n.pendingOspf6, bad = () => err(`${p}.pendingOspf6`, `node "${n.name}": pendingOspf6 is like {"processId": 1, "routerId": "1.1.1.1", "passive": ["eth0"]}`);
  if (!isObj(o) || Object.keys(o).some(k => !["routerId", "processId", "defaultOriginate", "passive"].includes(k))) return bad();
  if (o.routerId !== undefined && !isIp(o.routerId) || o.processId !== undefined && !(Number.isInteger(o.processId) && o.processId >= 1 && o.processId <= 65535) ||
    o.passive !== undefined && !(Array.isArray(o.passive) && o.passive.every(x => typeof x === "string" && x))) bad();
}
function checkRip(n, p, err) {
  const r = n.rip, names = Object.keys(isObj(n.ifaces) ? n.ifaces : {});
  if (!isObj(r)) return err(`${p}.rip`, `node "${n.name}": rip must be an object like {"networks": ["10.0.0.0/8"]}`);
  if (r.version !== undefined && r.version !== 1) err(p + ".rip.version", "Use version 1 for classful RIP. Omit version for RIPv2.");
  if (!Array.isArray(r.networks) || !r.networks.length) err(`${p}.rip.networks`, `node "${n.name}": rip needs networks: interface names or prefixes like 10.0.0.0/8`);
  else r.networks.forEach((x, j) => { if (!(isCidr(x) || names.includes(x))) err(`${p}.rip.networks[${j}]`, `node "${n.name}": "${x}" is neither one of its interfaces nor a prefix like 10.0.0.0/8`); });
  if (r.passive !== undefined && !(Array.isArray(r.passive) && r.passive.every(x => names.includes(x))))
    err(`${p}.rip.passive`, `node "${n.name}": passive must list some of its interfaces (${names.join(", ")})`);
  if (r.splitHorizon !== undefined && !["simple", "poisoned", "off"].includes(r.splitHorizon))
    err(`${p}.rip.splitHorizon`, `node "${n.name}": splitHorizon is "simple", "poisoned" or "off"`);
  if (r.timers !== undefined) {
    if (!isObj(r.timers)) err(`${p}.rip.timers`, `node "${n.name}": timers is {update, timeout, garbage, holdoff} in seconds`);
    else for (const [k, v] of Object.entries(r.timers)) {
      if (!["update", "timeout", "garbage", "holdoff"].includes(k)) err(`${p}.rip.timers.${k}`, `node "${n.name}": unknown RIP timer "${k}" (update, timeout, garbage, holdoff)`);
      else if (!(typeof v === "number" && (k === "holdoff" ? v >= 0 : v > 0))) err(`${p}.rip.timers.${k}`, `node "${n.name}": ${k} must be a number of seconds`);
    }
  }
  if (r.triggered !== undefined && typeof r.triggered !== "boolean") err(`${p}.rip.triggered`, `node "${n.name}": triggered is true or false`);
}

/** GRE tunnel interfaces of a router (gre.js): `tunnels` {"Tunnel0": {source, destination, key, mtu, keepalive}}; the address is in `ifaces`. */
function checkTunnels(n, p, err) {
  if (!isObj(n.tunnels)) return err(`${p}.tunnels`, `node "${n.name}": tunnels maps a tunnel name to its settings, like {"Tunnel0": {"source": "eth0", "destination": "198.51.100.1"}}`);
  const ports = [...new Set([...Object.keys(isObj(n.ifaces) ? n.ifaces : {}), ...nodeModelPorts(n).map(x => x.name)])].filter(x => !isTunnelName(x));   // the source may have no address yet
  for (const [name, t] of Object.entries(n.tunnels)) {
    const at = `${p}.tunnels.${name}`, bad = (k, m) => err(`${at}.${k}`, `node "${n.name}": ${name}: ${m}`);
    if (!isTunnelName(name)) { err(at, `node "${n.name}": a tunnel is named Tunnel and a number, not "${name}"`); continue; }
    if (!isObj(t)) { err(at, `node "${n.name}": ${name}'s settings are an object like {"source": "eth0", "destination": "198.51.100.1"}`); continue; }
    if (t.source !== undefined && !isIp(t.source) && !ports.includes(t.source)) bad("source", `the source is one of the router's interfaces or addresses, not ${JSON.stringify(t.source)}`);
    if (t.destination !== undefined && !isIp(t.destination)) bad("destination", `the destination is an IPv4 address, not ${JSON.stringify(t.destination)}`);
    if (t.key !== undefined && !(Number.isInteger(t.key) && t.key >= 0 && t.key <= 0xffffffff)) bad("key", "the key is a number from 0 to 4294967295");
    if (t.mtu !== undefined && !(Number.isInteger(t.mtu) && t.mtu >= 68 && t.mtu <= 1476)) bad("mtu", "the MTU is from 68 to 1476 bytes");
    const k = t.keepalive;
    if (k !== undefined && !(isObj(k) && Number.isInteger(k.seconds) && k.seconds >= 1 && k.seconds <= 32767 && Number.isInteger(k.retries) && k.retries >= 1 && k.retries <= 255))
      bad("keepalive", "keepalive is {seconds: 1-32767, retries: 1-255}");
    if (t.protection !== undefined && !(typeof t.protection === "string" && t.protection)) bad("protection", "protection is the name of an IPsec profile");
    for (const x of Object.keys(t)) if (!["source", "destination", "key", "mtu", "keepalive", "protection"].includes(x)) bad(x, `unknown tunnel setting "${x}"`);
  }
}

/** What a tunnel interface cannot have (yet): IPv6 in any form, and an address from DHCP (there is no Ethernet under it). */
function checkTunnelLimits(n, p, err) {
  const keys = x => Object.keys(isObj(x) ? x : {}).filter(isTunnelName);
  for (const [key, value] of [["ifaces6", n.ifaces6], ["linkLocal6", n.linkLocal6], ["ipv6Enable", Object.fromEntries((Array.isArray(n.ipv6Enable) ? n.ipv6Enable : []).map(x => [x, true]))], ["ra", n.ra], ["dhcp6", n.dhcp6], ["acl6.bind", n.acl6?.bind], ["ospf6.interfaces", n.ospf6?.interfaces]])
    for (const name of keys(value)) err(`${p}.${key}.${name}`, `node "${n.name}": ${name}: IPv6 over a tunnel is not modeled yet (remove its ${key.split(".")[0]} entry)`);
  for (const name of keys(n.ifaces)) if (n.ifaces[name] === "dhcp") err(`${p}.ifaces.${name}`, `node "${n.name}": ${name} is a tunnel: a DHCP address needs Ethernet, give it a fixed address`);
}

/** IPsec settings of a router (engine/src/ipsec.js). Names that point at something not there yet are allowed: the entry is just incomplete. */
function checkCrypto(n, p, err) {
  const c = n.crypto, root = `${p}.crypto`;
  const bad = (at, m) => err(`${root}${at ? "." + at : ""}`, `node "${n.name}": ${m}`);
  const object = (x, at, what) => { if (x === undefined) return []; if (!isObj(x)) { bad(at, `${what} is an object`); return []; } return Object.entries(x); };
  const keys = (x, at, known) => { for (const k of Object.keys(isObj(x) ? x : {})) if (!known.includes(k)) bad(`${at}${at ? "." : ""}${k}`, `unknown setting "${k}" (${known.join(", ")})`); };
  const oneOf = (x, at, list) => { if (x !== undefined && !list.includes(x)) bad(at, `${JSON.stringify(x)} is not one of ${list.join(", ")}`); };
  const text = (x, at) => { if (x !== undefined && !(typeof x === "string" && x)) bad(at, "expected a name"); };
  const address = (x, at) => { if (x !== undefined && !isIp(x)) bad(at, `${JSON.stringify(x)} is not an IPv4 address`); };
  const secret = (x, at) => { if (!(typeof x === "string" && x)) bad(at, "a pre-shared key is a text that is not empty"); };
  const algorithms = (x, at, integrity) => {
    oneOf(x.encryption, `${at}.encryption`, Object.keys(ENCRYPTION)); oneOf(x[integrity], `${at}.${integrity}`, Object.keys(INTEGRITY)); oneOf(x.group, `${at}.group`, GROUPS);
  };
  if (!isObj(c)) return bad("", "crypto is an object");
  keys(c, "", ["isakmp", "ikev2", "transformSets", "maps", "bind", "profiles"]);
  for (const part of ["isakmp", "ikev2"]) if (c[part] !== undefined && !isObj(c[part])) bad(part, `${part} is an object`);
  keys(c.isakmp, "isakmp", ["policies", "keys", "keepalive"]);
  const alive = (x, at, first, known) => {
    if (x === undefined) return;
    if (!isObj(x)) return bad(at, "dead peer detection settings are an object");
    keys(x, at, [first, "retry", ...known]);
    if (!(Number.isInteger(x[first]) && x[first] >= 10 && x[first] <= 3600)) bad(`${at}.${first}`, "the interval is from 10 to 3600 seconds");
    if (x.retry !== undefined && !(Number.isInteger(x.retry) && x.retry >= 2 && x.retry <= 60)) bad(`${at}.retry`, "the retry time is from 2 to 60 seconds");
  };
  alive(c.isakmp?.keepalive, "isakmp.keepalive", "seconds", ["periodic"]);
  for (const [number, x] of object(c.isakmp?.policies, "isakmp.policies", "policies")) {
    const at = `isakmp.policies.${number}`;
    if (!/^[1-9]\d{0,4}$/.test(number) || +number > 10000) bad(at, "a policy number is from 1 to 10000");
    if (!isObj(x)) { bad(at, "a policy is an object"); continue; }
    keys(x, at, ["encryption", "hash", "authentication", "group", "lifetime"]);
    algorithms(x, at, "hash"); oneOf(x.authentication, `${at}.authentication`, ["pre-share", "rsa-sig"]);
    if (x.lifetime !== undefined && !(Number.isInteger(x.lifetime) && x.lifetime >= 60 && x.lifetime <= 86400)) bad(`${at}.lifetime`, "the lifetime is from 60 to 86400 seconds");
  }
  for (const [peer, key] of object(c.isakmp?.keys, "isakmp.keys", "keys")) { address(peer, `isakmp.keys.${peer}`); secret(key, `isakmp.keys.${peer}`); }
  const k = c.ikev2;
  keys(k, "ikev2", ["proposals", "policies", "keyrings", "profiles"]);
  /** The entries of a table, each of which must be an object. */
  const each = (x, at, what) => object(x, at, what).filter(([name, v]) => isObj(v) || (bad(`${at}.${name}`, `${name} in ${at} is an object`), false));
  for (const [name, x] of each(k?.proposals, "ikev2.proposals", "proposals")) { keys(x, `ikev2.proposals.${name}`, ["encryption", "integrity", "group"]); algorithms(x, `ikev2.proposals.${name}`, "integrity"); }
  for (const [name, x] of each(k?.policies, "ikev2.policies", "policies")) { keys(x, `ikev2.policies.${name}`, ["proposals"]); if (x.proposals !== undefined && !Array.isArray(x.proposals)) bad(`ikev2.policies.${name}.proposals`, "proposals is a list of names"); }
  for (const [name, ring] of object(k?.keyrings, "ikev2.keyrings", "keyrings")) for (const [peer, x] of each(ring, `ikev2.keyrings.${name}`, "a keyring")) {
    const at = `ikev2.keyrings.${name}.${peer}`;
    keys(x, at, ["address", "key"]); address(x.address, `${at}.address`); if (x.key !== undefined) secret(x.key, `${at}.key`);
  }
  for (const [name, x] of each(k?.profiles, "ikev2.profiles", "profiles")) {
    const at = `ikev2.profiles.${name}`;
    keys(x, at, ["remote", "keyring", "authLocal", "authRemote", "dpd"]); address(x.remote, `${at}.remote`); text(x.keyring, `${at}.keyring`);
    for (const flag of ["authLocal", "authRemote"]) if (x[flag] !== undefined && typeof x[flag] !== "boolean") bad(`${at}.${flag}`, "true or false");
    alive(x.dpd, `${at}.dpd`, "interval", ["mode"]);
    if (isObj(x.dpd)) oneOf(x.dpd.mode, `${at}.dpd.mode`, DPD_MODES);
  }
  for (const [name, x] of object(c.transformSets, "transformSets", "transformSets")) {
    const at = `transformSets.${name}`;
    if (!isObj(x)) { bad(at, "a transform set is an object"); continue; }
    keys(x, at, ["encryption", "integrity", "mode"]);
    if (x.encryption === undefined) bad(`${at}.encryption`, "a transform set needs an encryption");
    oneOf(x.encryption, `${at}.encryption`, Object.keys(ENCRYPTION)); oneOf(x.integrity, `${at}.integrity`, Object.keys(INTEGRITY)); oneOf(x.mode, `${at}.mode`, ["tunnel", "transport"]);
  }
  for (const [name, entries] of object(c.maps, "maps", "maps")) for (const [seq, x] of object(entries, `maps.${name}`, "a crypto map")) {
    const at = `maps.${name}.${seq}`;
    if (!/^[1-9]\d{0,4}$/.test(seq) || +seq > 65535) bad(at, "an entry number is from 1 to 65535");
    if (!isObj(x)) { bad(at, "a crypto map entry is an object"); continue; }
    keys(x, at, ["peer", "transformSet", "acl", "ikev2Profile"]); address(x.peer, `${at}.peer`);
    for (const key of ["transformSet", "acl", "ikev2Profile"]) text(x[key], `${at}.${key}`);
  }
  const ports = [...new Set([...Object.keys(isObj(n.ifaces) ? n.ifaces : {}), ...nodeModelPorts(n).map(x => x.name)])].filter(x => !isTunnelName(x));
  for (const [port, map] of object(c.bind, "bind", "bind")) { if (!ports.includes(port)) bad(`bind.${port}`, `${port} is not one of its interfaces (${ports.join(", ")})`); text(map, `bind.${port}`); }
  for (const [name, x] of each(c.profiles, "profiles", "profiles")) { keys(x, `profiles.${name}`, ["transformSet", "ikev2Profile"]); text(x.transformSet, `profiles.${name}.transformSet`); text(x.ikev2Profile, `profiles.${name}.ikev2Profile`); }
}

/** A network saved when a trunk carried its native VLAN whether or not the list had it: say so when that VLAN is used on the switch.
 *  Not in a file with practice checks, where finding this may be the exercise. `onOpen`: said when the file is opened, not after every edit. */
function nativeNotAllowed(n, p, spec, warnings) {
  if (n.kind !== "switch" || !isObj(n.vlans) || spec.checks?.length || !Array.isArray(spec.links)) return;
  const links = spec.links.filter(l => Array.isArray(l) && typeof l[0] === "string" && typeof l[1] === "string");
  const far = {};   // this switch's cabled ports -> the device at the other end
  for (const [a, b] of links) for (const [x, y] of [[a, b], [b, a]]) if (x.startsWith(n.name + ":")) far[x.slice(n.name.length + 1)] = y.split(":")[0];
  const entries = Object.entries(n.vlans).filter(([, e]) => isObj(e)), channels = isObj(n.channels) ? n.channels : {};
  const wired = port => port in far || !!channels[port]?.ports?.some(x => x in far);
  const trunk = e => Array.isArray(e.trunk) && (e.mode === undefined || e.mode === "trunk");
  const bundled = new Set(Object.values(channels).flatMap(c => c?.ports ?? []));
  // cabled ports left at their default, which is VLAN 1: not a link to another switch, a bundle member or a routed port
  const untouched = Object.keys(far).some(x => !n.vlans[x] && !bundled.has(x) && n.ifaces?.[x] === undefined && spec.nodes.find(o => o?.name === far[x])?.kind !== "switch");
  const used = vlan => n.ifaces?.[`vlan${vlan}`] !== undefined || (vlan === 1 && untouched) ||
    entries.some(([port, e]) => wired(port) && !trunk(e) && (e.mode === undefined || e.mode === "access") && (e.voice === vlan || (e.access ?? 1) === vlan));
  for (const [port, e] of entries) {
    if (!trunk(e) || e.strictAllowed || !wired(port)) continue;
    const native = e.native ?? (e.mode ? 1 : null);   // a fixed trunk with no native setting never carried one untagged
    if (native === null || e.trunk.includes(native) || !used(native)) continue;
    warnings.push({path: `${p}.vlans.${port}`, plain: true, onOpen: true,
      message: `${n.name} port ${port}: VLAN ${native} is this trunk's native VLAN but is not on its allowed list, so data in VLAN ${native} does not cross.`});
  }
}

/** Cable keys of a node (cable.js, a teaching model): autoMdix, media, and on routers clockRate and encapsulation. `ports` are the names `media` etc. may mention. */
function checkCableKeys(n, p, err, warn, ports) {
  if (n.ethernet !== undefined && !isObj(n.ethernet)) err(p + ".ethernet", "Ethernet settings must map port names to speed and duplex");
  for (const [port, settings] of Object.entries(isObj(n.ethernet) ? n.ethernet : {})) {
    const path = p + ".ethernet." + port;
    if (n.media?.[port] === "serial" || port.includes(".") || /^(?:vlan|Po)\d+$/.test(port) || (n.model && !ports.has(port))) err(path, "Speed and duplex require a physical Ethernet port");
    else if (!ports.has(port)) warn(path, `${n.name} port ${port} has a speed or duplex setting but no cable.`, {plain: true});   // without a model, deleting the cable leaves nothing else that names the port
    if (!isObj(settings) || !Object.keys(settings).length || Object.keys(settings).some(k => k !== "speed" && k !== "duplex"))
      err(path, "Use speed, duplex, or both");
    else {
      if (settings.speed !== undefined && ![10, 100, 1000].includes(settings.speed)) err(path + ".speed", "Speed is 10, 100 or 1000 Mb/s");
      if (settings.duplex !== undefined && !["half", "full"].includes(settings.duplex)) err(path + ".duplex", 'Duplex is "half" or "full"');
    }
  }
  if (n.autoMdix !== undefined && typeof n.autoMdix !== "boolean") err(`${p}.autoMdix`, `node "${n.name}": autoMdix is true or false`);
  const portList = [...ports].join(", ") || "none";
  const media = isObj(n.media) ? n.media : {};
  if (n.media !== undefined) {
    if (!isObj(n.media)) err(`${p}.media`, `node "${n.name}": media maps a port to ${MEDIA.map(m => `"${m}"`).join(", ")}, like {"gi0": "fiber"}`);
    else for (const [port, m] of Object.entries(n.media)) {
      const q = `${p}.media.${port}`;
      if (!MEDIA.includes(m)) { err(q, `node "${n.name}": media of ${port} is ${MEDIA.map(x => `"${x}"`).join(", ")}, not ${JSON.stringify(m)}`); continue; }
      if (!ports.has(port)) err(q, `node "${n.name}": media names ${port}, which is not one of its ports (${portList})`);
      if (m === "serial") {
        if (n.kind !== "router") err(q, `node "${n.name}": ${port} cannot be serial: serial ports exist on routers only`);
        else {
          if (!MODELS[n.model]?.serialIPv6 && isObj(n.ifaces6) && port in n.ifaces6) err(q, `node "${n.name}": ${port} is serial, and IPv6 over a serial line is not modeled yet (remove its ifaces6 entry)`);
          if (isObj(n.ifaces) && n.ifaces[port] === "dhcp") err(q, `node "${n.name}": ${port} is serial: a DHCP address needs Ethernet, give it a fixed address`);
          if (/\./.test(port)) err(q, `node "${n.name}": ${port} is serial: a serial line carries no VLAN subinterfaces`);
        }
      }
    }
  }
  // a model's serial ports (models.js) are serial without a `media` entry: the same restrictions apply to them
  for (const x of nodeModelPorts(n)) if (x.media === "serial" && !(port => isObj(n.media) && port in n.media)(x.name)) {
    const q = `${p}.ifaces.${x.name}`;
    if (!MODELS[n.model]?.serialIPv6 && isObj(n.ifaces6) && x.name in n.ifaces6) err(q, `node "${n.name}": ${x.name} is serial, and IPv6 over a serial line is not modeled yet (remove its ifaces6 entry)`);
    if (isObj(n.ifaces) && n.ifaces[x.name] === "dhcp") err(q, `node "${n.name}": ${x.name} is serial: a DHCP address needs Ethernet, give it a fixed address`);
  }
  const serialPort = port => mediaOf(n, port) === "serial";
  if (n.bandwidth !== undefined) {
    if (!isObj(n.bandwidth)) err(`${p}.bandwidth`, `node "${n.name}": bandwidth maps a port to kilobits per second, like {"s0/0": 64}`);
    else for (const [port, v] of Object.entries(n.bandwidth)) {
      if (!ports.has(port) && !(n.kind === "switch" && Object.hasOwn(n.ifaces || {}, port))) err(`${p}.bandwidth.${port}`, `node "${n.name}": ${port} is not one of its interfaces`);
      else if (!(Number.isInteger(v) && v >= 1 && v <= 10000000)) err(`${p}.bandwidth.${port}`, `node "${n.name}": bandwidth of ${port} is a whole number of kilobits per second, 1 to 10000000`);
    }
  }
  if (n.arpTimeout !== undefined) {
    if (!isObj(n.arpTimeout)) err(`${p}.arpTimeout`, `node "${n.name}": arpTimeout maps an interface to seconds, like {"eth0": 600}`);
    else for (const [port, v] of Object.entries(n.arpTimeout)) {   // (a subinterface may be set up before it has an address)
      const known = name => ports.has(name) || Object.hasOwn(n.ifaces || {}, name);
      if (!known(port) && !(/\.\d+$/.test(port) && known(port.replace(/\.\d+$/, "")))) err(`${p}.arpTimeout.${port}`, `node "${n.name}": ${port} is not one of its interfaces`);
      else if (!(Number.isInteger(v) && v >= 0 && v <= 2147483)) err(`${p}.arpTimeout.${port}`, `node "${n.name}": the ARP timeout of ${port} is a whole number of seconds, 0 to 2147483`);
    }
  }
  for (const key of ["clockRate", "encapsulation"]) {
    if (n[key] === undefined) continue;
    if (!isObj(n[key])) { err(`${p}.${key}`, `node "${n.name}": ${key} maps a serial port to ${key === "clockRate" ? "bits per second, like {\"s0/0\": 64000}" : "\"hdlc\" or \"ppp\", like {\"s0/0\": \"ppp\"}"}`); continue; }
    for (const [port, v] of Object.entries(n[key])) {
      const q = `${p}.${key}.${port}`;
      if (!serialPort(port)) err(q, `node "${n.name}": ${key} is for serial ports, and ${port} is not (set "media": {"${port}": "serial"})`);
      if (key === "clockRate" && !(Number.isInteger(v) && v >= CLOCK_RATE_RANGE[0] && v <= CLOCK_RATE_RANGE[1])) err(q, `node "${n.name}": clockRate of ${port} is a whole number of bits per second, ${CLOCK_RATE_RANGE[0]} to ${CLOCK_RATE_RANGE[1]}`);
      if (key === "encapsulation" && !ENCAPSULATIONS.includes(v)) err(q, `node "${n.name}": encapsulation of ${port} is "hdlc" or "ppp", not ${JSON.stringify(v)}`);
    }
  }
  if (isObj(n.ospf) && isObj(n.ospf.interfaces)) for (const [port, c] of Object.entries(n.ospf.interfaces))
    if (serialPort(port) && isObj(c) && c.type === "broadcast") err(`${p}.ospf.interfaces.${port}.type`, `node "${n.name}": ${port} is serial, a point-to-point line: OSPF cannot run it as a broadcast network`);
}

/** The console cables: top-level "consoles": [["PC1", "R1"], ...], a PC (host or server) to a router or switch. They carry no frames. */
function checkConsoles(spec, err) {
  if (spec.consoles === undefined) return;
  if (!Array.isArray(spec.consoles)) return err("$.consoles", `consoles is a list of [from, to] pairs, like [["PC1", "R1"]]`);
  const kinds = new Map((Array.isArray(spec.nodes) ? spec.nodes : []).filter(n => isObj(n) && typeof n.name === "string").map(n => [n.name, n.kind]));
  const targets = new Map();
  spec.consoles.forEach((c, i) => {
    const p = `$.consoles[${i}]`;
    if (!Array.isArray(c) || c.length !== 2 || c.some(x => typeof x !== "string")) return err(p, `a console cable is ["PC1", "R1"]: a device name, then the router or switch it plugs into`);
    const [from, to] = c;
    if (!kinds.has(from)) err(p, `no node named "${from}"`);
    else if (!["host", "server"].includes(kinds.get(from))) err(p, `a console cable starts at a PC (host or server), not at ${kinds.get(from)} "${from}"`);
    if (!kinds.has(to)) err(p, `no node named "${to}"`);
    else if (!["router", "switch"].includes(kinds.get(to))) err(p, `a console cable ends at a router or switch, not at ${kinds.get(to)} "${to}"`);
    if (kinds.has(to)) { if (targets.has(to)) err(p, `${to} has one console port, and ${targets.get(to)} is already plugged into it`); else targets.set(to, from); }
  });
}

/** Check a spec. Returns {ok, errors: [{path, message}], warnings: [...]}; never throws. */
/** A provider's router reaches a PPPoE caller at an address from its own pool: that is a next hop, though on none of its subnets. */
const callerAddress = (n, via) => Object.values(n.pppoeServer || {}).some(s => Array.isArray(s?.pool) && s.pool.every(isIp) && ipToInt(via) >= ipToInt(s.pool[0]) && ipToInt(via) <= ipToInt(s.pool[1]));

/** What is wrong with a node's `modules`: the model, a slot or a card. */
function moduleProblems(n) {
  const slots = moduleSlots(n.model).map(String), list = slots.length > 1 ? `${slots.slice(0, -1).join(", ")} and ${slots.at(-1)}` : slots[0];
  if (!slots.length) return [`${n.name}: ${n.model === undefined ? "a device without a model" : `model ${n.model}`} has no module slots. Remove modules.`];
  if (!isObj(n.modules)) return [`${n.name}: modules must list each slot with its module, such as 1: serial.`];
  return Object.entries(n.modules).flatMap(([slot, card]) =>
    !slots.includes(slot) ? [`${n.name}: model ${n.model} has no slot ${slot}. Its slot${slots.length > 1 ? "s are" : " is"} ${list}.`]
      : !["serial", "gigabit", "empty"].includes(card) ? [`${n.name}: slot ${slot} cannot take ${JSON.stringify(card)}. Choose serial, gigabit or empty.`] : []);
}

export function validateSpec(spec) {
  const errors = [], warnings = [];
  const err = (path, message) => errors.push({path, message});
  const warn = (path, message, extra) => warnings.push({path, message, ...extra});
  if (!isObj(spec)) { err("$", "a spec must be a JSON object"); return {ok: false, errors, warnings}; }
  if (spec.version !== undefined && spec.version !== SPEC_VERSION)
    err("$.version", `unsupported spec version ${JSON.stringify(spec.version)} (this engine reads version ${SPEC_VERSION})`);
  if (Object.hasOwn(spec, "instructions") && (typeof spec.instructions !== "string" || [...spec.instructions].length > 20000))
    err("$.instructions", "Instructions must be text with at most 20,000 characters.");
  for (const k of Object.keys(spec)) if (!["version", "name", "about", "nodes", "links", "consoles", "layout", "instructions", "checks", "walls", "macsUsed"].includes(k)) warn(`$.${k}`, `unknown top-level key "${k}" (ignored)`);
  if (spec.walls !== undefined && !(Array.isArray(spec.walls) && spec.walls.length <= 100 && spec.walls.every(w => isObj(w) &&
      Object.keys(w).every(k => ["x", "y", "w", "h", "loss"].includes(k)) && ["x", "y", "w", "h"].every(k => Number.isFinite(w[k])) && w.w > 0 && w.h > 0 &&
      (w.loss === undefined || Number.isFinite(w.loss) && w.loss >= 0 && w.loss <= 60))))
    err("$.walls", "walls lists boxes {x, y, w, h, loss?}: metres, and 0 to 60 dB of signal taken off at each side of the box");
  if (spec.layout !== undefined && (!isObj(spec.layout) || Object.values(spec.layout).some(p => !Number.isFinite(p?.x) || !Number.isFinite(p?.y))))
    err("$.layout", "Layout entries need finite x and y coordinates.");
  if (!Array.isArray(spec.nodes)) err("$.nodes", "nodes must be an array");
  if (!Array.isArray(spec.links)) err("$.links", "links must be an array");

  if (Array.isArray(spec.nodes)) checkMacs(spec.nodes.filter(isObj).length === spec.nodes.length ? spec.nodes : [], err, spec.macsUsed);
  const ifaces = new Map();   // name -> {kind, ifaces:Set}
  (Array.isArray(spec.nodes) ? spec.nodes : []).forEach((n, i) => {
    const p = `$.nodes[${i}]`;
    if (!isObj(n)) return err(p, "a node must be an object");
    if (typeof n.name !== "string" || !n.name) return err(`${p}.name`, "every node needs a name");
    if (n.name.includes(":")) err(`${p}.name`, `node name "${n.name}" may not contain ":" (links use "node:iface")`);
    if (n.hostname !== undefined && !validHostname(n.hostname)) err(`${p}.hostname`, "hostname must start with a letter and use letters, digits, hyphens or underscores");
    if (n.management !== undefined) for (const [key, msg] of managementProblems(n.management, hostnameOf(n)))
      err(`${p}.management${key ? "." + key : ""}`, msg);
    if (n.management?.logging !== undefined && n.kind !== "router" && n.kind !== "switch") err(`${p}.management.logging`, `node "${n.name}": event logging (console, buffer, syslog hosts) is for routers and switches`);
    if (n.pcFiles !== undefined && (!validFiles(n.pcFiles) || Object.values(n.pcFiles).some(file => typeof file !== "string")))
      err(p + ".pcFiles", "Use a valid file name and text for each saved command result.");
    if (n.flash !== undefined && (!["router", "switch"].includes(n.kind) || !validFiles(n.flash) ||
      Object.values(n.flash).reduce((total, file) => total + fileSize(file), 0) > FLASH_CAPACITY))
      err(`${p}.flash`, "Flash must map file names to files totaling at most 64 MiB on a router or switch");
    for (const key of ["powerOff", "bootMonitor"]) if (n[key] !== undefined && typeof n[key] !== "boolean") err(`${p}.${key}`, `node "${n.name}": ${key} is true or false`);
    if (n.bootMonitor !== undefined && !["router", "switch"].includes(n.kind)) err(`${p}.bootMonitor`, `node "${n.name}": only a router or switch has a boot monitor`);
    if (n.configRegister !== undefined && (n.kind !== "router" || !["0x2102", "0x2142"].includes(n.configRegister)))
      err(`${p}.configRegister`, `node "${n.name}": the configuration register is 0x2102 or 0x2142, on a router`);
    if (n.vlanDatDeleted !== undefined && (n.kind !== "switch" || n.vlanDatDeleted !== true)) err(`${p}.vlanDatDeleted`, `node "${n.name}": vlanDatDeleted is true on a switch whose vlan.dat was deleted`);
    if (n.configOld !== undefined) {
      if (n.kind !== "switch" || n.configOld === null) err(`${p}.configOld`, `node "${n.name}": configOld is a switch's saved configuration set aside`);
      else for (const [key, msg] of startupProblems(n.configOld, "switch")) err(`${p}.configOld${key ? "." + key : ""}`, msg);
    }
    if (n.startupConfig !== undefined) for (const [key, msg] of startupProblems(n.startupConfig, n.kind))
      err(`${p}.startupConfig${key ? "." + key : ""}`, msg);
    const dup = ifaces.has(n.name);
    if (dup) err(`${p}.name`, `duplicate node name "${n.name}"`);
    if (!KINDS.includes(n.kind)) return err(`${p}.kind`, `node "${n.name}": kind must be one of ${KINDS.join(", ")}`);
    checkWireless(n, p, err);
    checkPower(n, p, err);
    if (n.kind === "cloud" || n.kind === "modem") {
      if (n.model === undefined) err(`${p}.model`, `node "${n.name}": a ${n.kind} needs a model (${modelNames(n.kind).join(", ")})`);
      for (const k of ["hostname", "management", "startupConfig", "shutdown"]) if (n[k] !== undefined) err(`${p}.${k}`, `node "${n.name}": a ${n.kind} has no console, so it cannot have ${k}`);
      if (n.modem !== undefined) for (const m of modemProblems(n)) err(`${p}.modem.${m.key}`, `node "${n.name}": ${m.message}`);
    }
    if (n.kind === "hub") {
      if (n.model === undefined) err(`${p}.model`, `node "${n.name}": a hub needs a model (${modelNames("hub").join(", ")})`);
      for (const k of ["hostname", "management", "startupConfig", "shutdown"]) if (n[k] !== undefined) err(`${p}.${k}`, `node "${n.name}": a hub has no settings, so it cannot have ${k}`);
    }
    let mp = [];   // the ports of the node's hardware model (models.js): they exist from the start, cabled or not
    if (n.modules !== undefined) for (const message of moduleProblems(n)) err(`${p}.modules`, message);
    if (n.model !== undefined) {
      if (typeof n.model !== "string" || !MODELS[n.model]) err(`${p}.model`, `node "${n.name}": model must be one of ${modelNames().map(m => `"${m}"`).join(", ")}, not ${JSON.stringify(n.model)}`);
      else if (MODELS[n.model].kind !== n.kind) err(`${p}.model`, `node "${n.name}": model ${n.model} is a ${MODELS[n.model].kind}, and this node is a ${n.kind} (models for a ${n.kind}: ${modelNames(n.kind).join(", ") || "none"})`);
      else mp = nodeModelPorts(n).map(x => x.name);
    }
    const fixed = nodeModelPorts(n).map(port => port.name);
    const hasPort = pn => fixed.includes(pn) || (Array.isArray(spec.links) ? spec.links : []).some(l => Array.isArray(l) && l.slice(0, 2).includes(`${n.name}:${pn}`));
    const names = [...new Set([...Object.keys(isObj(n.ifaces) ? n.ifaces : {}), ...Object.keys(isObj(n.ifaces6) ? n.ifaces6 : {}), ...Object.keys(linkLocalsOf(n) || {}), ...(Array.isArray(n.slaac) ? n.slaac.filter(x => typeof x === "string") : []), ...Object.keys(isObj(n.ra) ? n.ra : {}), ...Object.keys(isObj(n.dhcp6) ? n.dhcp6 : {})])];   // ifaces6 names count too
    // "eth0.10" is an 802.1Q subinterface of eth0: eth0 exists (and is what gets cabled) even if it has no address
    const loopback = x => /^Loopback\d+$/.test(x) && (n.kind === "router" || n.kind === "switch" && !isLayer2(n));
    const subifs = new Set(n.kind === "switch" ? [] : names.filter(x => SUBIF_RE.test(x)));
    const parents = [...subifs].map(x => x.match(SUBIF_RE)[1]);
    if (!dup) ifaces.set(n.name, {kind: n.kind, ifaces: new Set([...names.filter(x => !subifs.has(x)), ...parents, ...fixed]), virtual: new Set(names.filter(x => loopback(x) || (n.kind === "switch" ? /^vlan\d+$/.test(x) : subifs.has(x)))), model: mp.length ? n.model : null});
    const tunnel = x => n.kind === "router" && (isObj(n.tunnels) && x in n.tunnels || isObj(n.dialers) && x in n.dialers);   // no port behind a tunnel or dialer interface
    if (mp.length && n.kind !== "switch") for (const x of [...names.filter(x => !subifs.has(x)), ...parents]) if (!mp.includes(x) && !tunnel(x) && !loopback(x))
      err(`${p}.ifaces.${x}`, `node "${n.name}": "${x}" is not a port of model ${n.model} (its ports: ${portSummary(n.model, n)})`);
    if (n.supplicant !== undefined) {
      const s = n.supplicant;
      if (!isObj(s) || Object.keys(s).some(k => k !== "username" && k !== "password") || !radiusText(s.username, 253) || !radiusText(s.password, 128))
        err(`${p}.supplicant`, `node "${n.name}": 802.1X on a PC needs a username and a password`);
    }
    if (n.model === "IP-PHONE" && names.length) err(`${p}.ifaces`, `node "${n.name}": an IP phone takes no interfaces: its address always comes from DHCP in the voice VLAN it learns from the switch's CDP (engine/src/phone.js)`);
    for (const x of subifs) {
      const [, parent, number] = x.match(SUBIF_RE), vid = n.subifVlan?.[x] ?? +number;
      if (!(vid >= 1 && vid <= 4094) && n.subifVlan?.[x] !== 0) err(`${p}.ifaces.${x}`, `node "${n.name}": subinterface ${x}: VLAN ${vid} is not 1-4094`);
      if (mp.length && n.kind === "router" && mediaOf(n, parent) === "serial")
        err(`${p}.ifaces.${x}`, `node "${n.name}": ${parent} is serial. VLAN subinterfaces require an Ethernet port.`);
      if (x.length > 15 && !n.model) warn(`${p}.ifaces.${x}`, `node "${n.name}": Linux interface names are at most 15 characters ("${x}")`);
    }
    for (const x of names) if (n.kind !== "switch" && x.includes(".") && !subifs.has(x))
      err(`${p}.ifaces.${x}`, `node "${n.name}": "${x}": a name with a dot is a VLAN subinterface, written parent.vid like eth0.10`);
    for (const k of Object.keys(n)) if (![...NODE_KEYS.common, ...NODE_KEYS[n.kind]].includes(k))
      warn(`${p}.${k}`, `node "${n.name}" (${n.kind}): unknown key "${k}" (ignored)`);
    const cabled = (Array.isArray(spec.links) ? spec.links : []).flatMap(l => Array.isArray(l) ? l.slice(0, 2) : []).filter(e => typeof e === "string" && e.startsWith(n.name + ":")).map(e => e.slice(n.name.length + 1));
    // a cabled port takes speed and duplex before it has an address (a configuration pasted into an empty router sets them first)
    checkCableKeys(n, p, err, warn, n.kind === "switch" ? new Set([...mp, ...cabled]) : new Set(names.filter(x => !subifs.has(x)).concat(parents, mp, cabled)));
    {   // shutdown and descriptions: a list / map over the node's own interface names
      const known = pn => hasPort(pn) || names.includes(pn) || (n.kind === "switch" && (/^vlan\d+$/.test(pn) && isObj(n.ifaces) && pn in n.ifaces || (isObj(n.channels) && pn in n.channels)));
      if (n.shutdown !== undefined) {
        if (!Array.isArray(n.shutdown) || n.shutdown.some(x => typeof x !== "string" || !x)) err(`${p}.shutdown`, `node "${n.name}": shutdown is a list of interface names, like ["eth1"]`);
        else {
          if (new Set(n.shutdown).size !== n.shutdown.length) err(`${p}.shutdown`, `node "${n.name}": shutdown lists an interface twice`);
          for (const pn of n.shutdown) {
            if (!known(pn)) err(`${p}.shutdown`, `node "${n.name}": shutdown names "${pn}", which is not an interface of this node`);
            else if (n.kind === "switch" && !loopback(pn) && !/^vlan\d+$/.test(pn) && !(isObj(n.channels) && pn in n.channels)) err(`${p}.shutdown`, `node "${n.name}": on a switch, shutdown is for VLAN interfaces and port-channels; list a port in "blocked" instead`);
          }
        }
      }
      if (n.descriptions !== undefined) {
        if (!isObj(n.descriptions) || !Object.values(n.descriptions).every(v => typeof v === "string" && v && !/[\r\n]/.test(v))) err(`${p}.descriptions`, `node "${n.name}": descriptions maps interface names to one-line notes, like {"eth0": "uplink to R2"}`);
        else for (const pn of Object.keys(n.descriptions)) if (!known(pn) && !(n.kind === "switch" && pn === "vlan1")) err(`${p}.descriptions`, `node "${n.name}": descriptions names "${pn}", which is not an interface of this node`);
      }
    }
    if (n.kind === "switch") {
      if (n.vlanIds !== undefined && !(Array.isArray(n.vlanIds) && n.vlanIds.every(v => Number.isInteger(v) && v >= 1 && v <= 4094)))
        err(`${p}.vlanIds`, `node "${n.name}": vlanIds is a list of VLAN numbers (1-4094) that exist without a name, like [10, 20]`);
      for (const [port, vlan] of Object.entries(isObj(n.vlans) ? n.vlans : {})) {
        const q = `${p}.vlans.${port}`;
        if (!isObj(vlan)) { err(q, `node "${n.name}": vlans.${port} must be an object like {"access": 10} or {"mode": "trunk", "trunk": [10, 20]}`); continue; }
        for (const k of Object.keys(vlan)) if (!["mode", "access", "trunk", "native", "strictAllowed", "nonegotiate", "voice"].includes(k)) err(`${q}.${k}`, `node "${n.name}": unknown port key "${k}"`);
        if (vlan.mode !== undefined && !DTP_MODES.includes(vlan.mode)) err(`${q}.mode`, `node "${n.name}": mode is one of ${DTP_MODES.join(", ")}`);
        if (vlan.mode === undefined && (vlan.access === undefined) === (vlan.trunk === undefined)) err(q, `node "${n.name}": ${port} needs "access" or "trunk" (or a "mode")`);
        if (vlan.trunk !== undefined && vlan.trunk !== "all" && !Array.isArray(vlan.trunk)) err(q + ".trunk", `node "${n.name}": ${port}: trunk is a list of VLAN numbers like [10, 20], or "all" (every VLAN, 1-4094)`);
        if (vlan.strictAllowed !== undefined && (vlan.strictAllowed !== true || !(Array.isArray(vlan.trunk) || vlan.trunk === "all")))
          err(q + ".strictAllowed", "Use true with a trunk VLAN list, or leave it out");
        if (vlan.nonegotiate !== undefined && (vlan.nonegotiate !== true || !["access", "trunk"].includes(vlan.mode))) err(q + ".nonegotiate", `node "${n.name}": nonegotiate is true on a port whose mode is access or trunk (a dynamic port has to negotiate)`);
        if (vlan.voice !== undefined && (vlan.mode === "trunk" || (vlan.mode === undefined && vlan.access === undefined))) err(q + ".voice", `node "${n.name}": a voice VLAN belongs to an access port, not a trunk`);
        if (vlan.voice !== undefined && vlan.voice === (vlan.access ?? 1)) err(q + ".voice", `node "${n.name}": the voice VLAN must differ from the access VLAN`);
      }
      if (n.ipRouting !== undefined && n.ipRouting !== false) err(p + ".ipRouting", "Use false to disable IPv4 forwarding. Omit ipRouting to enable it.");
      if (n.dhcpSnooping !== undefined) {   // {"trusted": ["p1"]}: DHCP snooping on, only the listed ports may carry DHCP server messages (see Switch in network.js)
        const q = `${p}.dhcpSnooping`, ds = n.dhcpSnooping;
        if (!isObj(ds) || (ds.trusted !== undefined && !Array.isArray(ds.trusted))) err(q, `node "${n.name}": dhcpSnooping must be an object like {"trusted": ["p1"]}`);
        else {
          for (const pn of ds.trusted || []) if (!hasPort(pn) && !(isObj(n.channels) && pn in n.channels)) err(`${q}.trusted`, `node "${n.name}": dhcpSnooping trusts port "${pn}", which has no cable in the links`);
          // the extras (engine/src/l2guard.js, teaching model): vlans, rateLimit, arpInspection {vlans, trusted, limit}, ipSourceGuard
          const vlanList = (v, w) => { if (!(Array.isArray(v) && v.every(x => Number.isInteger(x) && x >= 1 && x <= 4094))) err(w, `node "${n.name}": ${w.slice(p.length + 1)} is a list of VLAN numbers (1-4094)`); };
          const switchPort = pn => hasPort(pn) || (isObj(n.channels) && pn in n.channels);
          const rates = (v, w) => { if (!(isObj(v) && Object.entries(v).every(([pn, r]) => switchPort(pn) && Number.isInteger(r) && r >= 1 && r <= 2048))) err(w, `node "${n.name}": ${w.slice(p.length + 1)} must map cabled ports to packets per second (1-2048), like {"p2": 15}`); };
          for (const k of Object.keys(ds)) if (!["off", "trusted", "vlans", "rateLimit", "arpInspection", "ipSourceGuard", "option82", "option82AllowUntrusted"].includes(k)) warn(`${q}.${k}`, `node "${n.name}": dhcpSnooping: unknown key "${k}" (ignored)`);
          if (ds.vlans !== undefined) vlanList(ds.vlans, `${q}.vlans`);
          for (const k of ["off", "option82", "option82AllowUntrusted"]) if (ds[k] !== undefined && typeof ds[k] !== "boolean") err(`${q}.${k}`, `node "${n.name}": dhcpSnooping.${k} is true or false`);
          if (ds.rateLimit !== undefined) rates(ds.rateLimit, `${q}.rateLimit`);
          if (ds.ipSourceGuard !== undefined && !(Array.isArray(ds.ipSourceGuard) && ds.ipSourceGuard.every(pn => typeof pn === "string" && hasPort(pn) && !(ds.trusted || []).includes(pn)))) err(`${q}.ipSourceGuard`, `node "${n.name}": dhcpSnooping.ipSourceGuard is a list of cabled ports that are not trusted`);
          if (ds.arpInspection !== undefined) {
            const a = ds.arpInspection;
            if (!isObj(a)) err(`${q}.arpInspection`, `node "${n.name}": dhcpSnooping.arpInspection must be an object like {"vlans": [10], "trusted": ["p1"]}`);
            else {
              vlanList(a.vlans, `${q}.arpInspection.vlans`);
              if (a.trusted !== undefined && !(Array.isArray(a.trusted) && a.trusted.every(switchPort))) err(`${q}.arpInspection.trusted`, `node "${n.name}": dhcpSnooping.arpInspection.trusted is a list of cabled ports`);
              if (a.limit !== undefined) rates(a.limit, `${q}.arpInspection.limit`);
              if (a.validate !== undefined && !(Array.isArray(a.validate) && a.validate.every(x => ["src-mac", "dst-mac", "ip"].includes(x)))) err(`${q}.arpInspection.validate`, `node "${n.name}": dhcpSnooping.arpInspection.validate lists "src-mac", "dst-mac" or "ip"`);
              for (const k of Object.keys(a)) if (!["vlans", "trusted", "limit", "validate", "acls", "filters"].includes(k)) warn(`${q}.arpInspection.${k}`, `node "${n.name}": dhcpSnooping.arpInspection: unknown key "${k}" (ignored)`);
              // static ARP ACLs (l2guard.js): acls {NAME: [{action, ip, mac}]} and the per-VLAN filters {"10": {acl, static}}
              const macOk = s => s === "any" || (typeof s === "string" && /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(s));
              if (a.acls !== undefined) {
                if (!isObj(a.acls)) err(`${q}.arpInspection.acls`, `node "${n.name}": dhcpSnooping.arpInspection.acls must map ARP access list names to lists of entries`);
                else for (const [an, rules] of Object.entries(a.acls)) {
                  const w = `${q}.arpInspection.acls.${an}`;
                  if (!/^[A-Za-z0-9][\w.-]*$/.test(an)) err(w, `node "${n.name}": ARP access list name "${an}" is letters, digits, dot, dash and underscore`);
                  if (!Array.isArray(rules)) { err(w, `node "${n.name}": ARP access list ${an} is a list of entries like {"action": "permit", "ip": "10.0.0.5", "mac": "00:00:0c:11:22:33"}`); continue; }
                  rules.forEach((r, i) => {
                    if (!isObj(r) || !["permit", "deny"].includes(r.action) || !(r.ip === "any" || isIp(r.ip)) || !macOk(r.mac)) err(`${w}[${i}]`, `node "${n.name}": ARP access list ${an} entry ${i + 1} needs "action" permit or deny, "ip" (an address or "any") and "mac" (aa:bb:cc:dd:ee:ff or "any")`);
                  });
                }
              }
              if (a.filters !== undefined) {
                if (!isObj(a.filters)) err(`${q}.arpInspection.filters`, `node "${n.name}": dhcpSnooping.arpInspection.filters must map VLAN numbers to {"acl": NAME, "static": true}`);
                else for (const [vid, f] of Object.entries(a.filters)) {
                  const w = `${q}.arpInspection.filters.${vid}`;
                  if (!/^\d+$/.test(vid) || +vid < 1 || +vid > 4094) err(w, `node "${n.name}": filter key "${vid}" is a VLAN number (1-4094)`);
                  else if (!isObj(f) || typeof f.acl !== "string" || (f.static !== undefined && f.static !== true) || Object.keys(f).some(k => !["acl", "static"].includes(k))) err(w, `node "${n.name}": the ARP filter of VLAN ${vid} is {"acl": NAME} or {"acl": NAME, "static": true}`);
                  else if (!(isObj(a.acls) && Array.isArray(a.acls[f.acl]))) warn(w, `node "${n.name}": the ARP filter of VLAN ${vid} names ARP access list "${f.acl}", which is not defined: it matches nothing (bindings decide${f.static ? "; with static every ARP packet is dropped" : ""})`);
                }
              }
            }
          }
        }
      }
      if (n.igmp !== undefined) {   // {"querier": true, "vlansOff": [20], "queryInterval": 125, ...}: IGMP snooping (engine/src/igmp.js)
        const q = `${p}.igmp`, g = n.igmp, nums = ["queryInterval", "queryResponseInterval", "membershipInterval", "querierInterval", "lastMemberInterval", "lastMemberCount", "startupQueryCount", "startupQueryInterval"];
        if (!isObj(g)) err(q, `node "${n.name}": igmp must be an object like {"querier": true}`);
        else {
          for (const k of Object.keys(g)) if (!["off", "querier", "vlansOff", ...nums].includes(k)) err(`${q}.${k}`, `node "${n.name}": unknown igmp key "${k}" (known: off, querier, vlansOff, ${nums.join(", ")})`);
          for (const k of ["off", "querier"]) if (g[k] !== undefined && typeof g[k] !== "boolean") err(`${q}.${k}`, `node "${n.name}": igmp.${k} is true or false`);
          if (g.vlansOff !== undefined && !(Array.isArray(g.vlansOff) && g.vlansOff.every(v => Number.isInteger(v) && v >= 1 && v <= 4094))) err(`${q}.vlansOff`, `node "${n.name}": igmp.vlansOff is a list of VLAN numbers (1-4094)`);
          for (const k of nums) if (g[k] !== undefined && !(typeof g[k] === "number" && g[k] > 0 && g[k] <= 100000)) err(`${q}.${k}`, `node "${n.name}": igmp.${k} must be a positive number (seconds, or a count)`);
        }
      }
      if (n.forwardLldp !== undefined && typeof n.forwardLldp !== "boolean") err(`${p}.forwardLldp`, `node "${n.name}": forwardLldp is true or false`);
      if (n.vlanNames !== undefined && !(isObj(n.vlanNames) && Object.entries(n.vlanNames).every(([id, v]) => /^\d+$/.test(id) && +id >= 1 && +id <= 4094 && typeof v === "string" && v)))
        err(`${p}.vlanNames`, `node "${n.name}": vlanNames must map VLAN numbers (1-4094) to non-empty names, like {"10": "sales"}`);
      if (n.vlanDb !== undefined) {   // the explicit VLAN database (vlandb.js): authoritative when present
        const q = `${p}.vlanDb`;
        if (!isObj(n.vlanDb)) err(q, `node "${n.name}": vlanDb maps VLAN numbers to settings, like {"10": {"name": "sales"}, "20": {"state": "suspend"}}`);
        else {
          if (n.vlanNames !== undefined || n.vlanIds !== undefined) err(q, `node "${n.name}": vlanDb is the whole VLAN database; drop vlanNames and vlanIds (put the names in vlanDb)`);
          const names = new Map();
          for (const [id, e] of Object.entries(n.vlanDb)) {
            if (!/^\d+$/.test(id) || +id < 1 || +id > 4094) { err(`${q}.${id}`, `node "${n.name}": vlanDb key "${id}" is not a VLAN number (1-4094)`); continue; }
            if (!isObj(e)) { err(`${q}.${id}`, `node "${n.name}": vlanDb ${id} is an object like {"name": "sales"}`); continue; }
            for (const k of Object.keys(e)) if (!["name", "state", "shutdown"].includes(k)) err(`${q}.${id}.${k}`, `node "${n.name}": unknown vlanDb key "${k}" (name, state, shutdown)`);
            if (e.name !== undefined && !(typeof e.name === "string" && e.name && e.name.length <= 32 && !/[\r\n]/.test(e.name))) err(`${q}.${id}.name`, `node "${n.name}": a VLAN name is 1 to 32 characters on one line`);
            else if (e.name !== undefined) { if (names.has(e.name)) err(`${q}.${id}.name`, `node "${n.name}": VLAN ${id} and VLAN ${names.get(e.name)} have the same name "${e.name}"`); else names.set(e.name, id); }
            if (e.state !== undefined && !VLAN_STATES.includes(e.state)) err(`${q}.${id}.state`, `node "${n.name}": a VLAN's state is "active" or "suspend"`);
            if (e.shutdown !== undefined && e.shutdown !== true) err(`${q}.${id}.shutdown`, `node "${n.name}": shutdown is true (leave it out for a VLAN that is not shut down)`);
            if (isBuiltinVlan(+id) && (e.state === "suspend" || e.shutdown)) err(`${q}.${id}`, `node "${n.name}": VLAN ${id} always exists and cannot be suspended or shut down`);
          }
        }
      }
      if (n.vtp !== undefined) {   // VTP (vtp.js)
        const q = `${p}.vtp`, v = n.vtp, say = (key, text) => err(`${q}.${key}`, `node "${n.name}": ${text}`);
        if (!isObj(v)) err(q, `node "${n.name}": vtp is an object like {"mode": "client", "domain": "lab"}`);
        else {
          for (const k of Object.keys(v)) if (!["mode", "domain", "password", "version", "revision", "updater"].includes(k)) say(k, `unknown vtp key "${k}" (mode, domain, password, version, revision, updater)`);
          if (v.mode !== undefined && !VTP_MODES.includes(v.mode)) say("mode", "the VTP mode is server, client, transparent or off");
          if (v.domain !== undefined && !(typeof v.domain === "string" && v.domain.length <= 32 && !/\s/.test(v.domain))) say("domain", "a VTP domain name is at most 32 characters, with no spaces");
          if (v.password !== undefined && !(typeof v.password === "string" && v.password && v.password.length <= 32 && !/\s/.test(v.password))) say("password", "a VTP password is 1 to 32 characters, with no spaces");
          if (v.version === 3) say("version", "VTP version 3 is not simulated: use 1 or 2");
          else if (v.version !== undefined && v.version !== 1 && v.version !== 2) say("version", "the VTP version is 1 or 2");
          if (v.revision !== undefined && !(Number.isInteger(v.revision) && v.revision >= 0 && v.revision <= 4294967295)) say("revision", "the VTP revision is a whole number, 0 or more");
          if (v.updater !== undefined && !(typeof v.updater === "string" && /^(\d{1,3}\.){3}\d{1,3}$/.test(v.updater))) say("updater", "the VTP updater is an IPv4 address");
          if (v.mode === undefined || v.mode === "server" || v.mode === "client") {
            const extended = [...Object.keys(n.vlanDb || {}), ...Object.keys(n.vlanNames || {}), ...(Array.isArray(n.vlanIds) ? n.vlanIds : [])].map(Number).filter(id => id > 1005);
            if (extended.length) say("mode", `VLAN ${extended[0]} is above 1005: such VLANs need VTP mode transparent or off`);
          }
        }
      }
      if (n.blocked !== undefined && !(Array.isArray(n.blocked) && n.blocked.every(x => typeof x === "string")))
        err(`${p}.blocked`, `node "${n.name}": blocked must be a list of port names`);
      if (n.agingTime !== undefined && !(typeof n.agingTime === "number" && Number.isFinite(n.agingTime) && n.agingTime > 0))
        err(`${p}.agingTime`, `node "${n.name}": agingTime must be a number of seconds above 0 (default 300; Linux bridges treat 0 as "expire at once", which is not modeled)`);
      if (isObj(n.stp) && n.stp.autoEdge !== undefined && (typeof n.stp.autoEdge !== "boolean" || !["rstp", "rapid-pvst"].includes(n.stp.mode))) err(`${p}.stp.autoEdge`, `node "${n.name}": stp.autoEdge is true or false, and is for rapid spanning tree ("mode": "rstp" or "rapid-pvst")`);
      if (isObj(n.stp)) {   // mode: stp (default, classic, Linux-validated), rstp, or the per-VLAN teaching-model modes pvst / rapid-pvst (engine/src/pvst.js)
        const st = n.stp, q = `${p}.stp`, perVlan = ["pvst", "rapid-pvst"].includes(st.mode);
        if (st.mode !== undefined && !["stp", "rstp", "pvst", "rapid-pvst"].includes(st.mode)) err(`${q}.mode`, `node "${n.name}": stp.mode is "stp", "rstp", "pvst" or "rapid-pvst"`);
        const prio4k = v => Number.isInteger(v) && v >= 0 && v <= 61440 && v % 4096 === 0;
        if (perVlan && st.priority !== undefined && !prio4k(st.priority)) err(`${q}.priority`, `node "${n.name}": with per-VLAN spanning tree the bridge priority is a multiple of 4096 (0 to 61440): the VLAN number fills the low 12 bits`);
        if (!perVlan && st.vlans !== undefined) err(`${q}.vlans`, `node "${n.name}": per-VLAN settings (stp.vlans) need "mode": "pvst" or "rapid-pvst"`);
        if (!perVlan && st.portfastDefault !== undefined) err(`${q}.portfastDefault`, `node "${n.name}": stp.portfastDefault needs "mode": "pvst" or "rapid-pvst"`);
        if (st.portfastDefault !== undefined && typeof st.portfastDefault !== "boolean") err(`${q}.portfastDefault`, `node "${n.name}": stp.portfastDefault is true or false`);
        if (!perVlan && st.bpduGuardDefault !== undefined) err(`${q}.bpduGuardDefault`, `node "${n.name}": stp.bpduGuardDefault needs "mode": "pvst" or "rapid-pvst"`);
        if (st.bpduGuardDefault !== undefined && typeof st.bpduGuardDefault !== "boolean") err(`${q}.bpduGuardDefault`, `node "${n.name}": stp.bpduGuardDefault is true or false`);
        if (st.loopGuardDefault !== undefined && typeof st.loopGuardDefault !== "boolean") err(`${q}.loopGuardDefault`, `node "${n.name}": stp.loopGuardDefault is true or false`);
        if (st.vlans !== undefined) {
          if (!isObj(st.vlans)) err(`${q}.vlans`, `node "${n.name}": stp.vlans must be an object like {"10": {"priority": 4096}}`);
          else for (const [vid, v] of Object.entries(st.vlans)) {
            const w = `${q}.vlans.${vid}`;
            if (!/^\d+$/.test(vid) || +vid < 1 || +vid > 4094) { err(w, `node "${n.name}": stp.vlans key "${vid}" is a VLAN number 1-4094`); continue; }
            if (!isObj(v)) { err(w, `node "${n.name}": stp.vlans.${vid} must be an object`); continue; }
            for (const k of Object.keys(v)) if (!["priority", "cost", "portPriority"].includes(k)) warn(`${w}.${k}`, `node "${n.name}": stp.vlans.${vid}: unknown key "${k}" (ignored)`);
            if (v.priority !== undefined && !prio4k(v.priority)) err(`${w}.priority`, `node "${n.name}": stp.vlans.${vid}.priority is a multiple of 4096 (0 to 61440)`);
            if (v.cost !== undefined && !(isObj(v.cost) && Object.values(v.cost).every(c => Number.isInteger(c) && c >= 1))) err(`${w}.cost`, `node "${n.name}": stp.vlans.${vid}.cost must be an object like {"p1": 100}`);
            if (v.portPriority !== undefined && !(isObj(v.portPriority) && Object.values(v.portPriority).every(c => Number.isInteger(c) && c >= 0 && c <= 240 && c % 16 === 0))) err(`${w}.portPriority`, `node "${n.name}": stp.vlans.${vid}.portPriority must be an object of multiples of 16 from 0 to 240, like {"p1": 64}`);
          }
        }
      }
      for (const k of ["bpduGuard", "rootGuard", "loopGuard"]) if (isObj(n.stp) && n.stp[k] !== undefined) {   // stp.bpduGuard / stp.rootGuard: {"p1": true}; the bridge port flags guard and root_block (stp.js)
        const q = `${p}.stp.${k}`;
        if (!isObj(n.stp[k]) || !Object.values(n.stp[k]).every(v => typeof v === "boolean")) err(q, `node "${n.name}": stp.${k} must be an object like {"p1": true}`);
        else {
          for (const pn of Object.keys(n.stp[k])) if (!hasPort(pn) && !(isObj(n.channels) && pn in n.channels)) err(q, `node "${n.name}": stp.${k} names port "${pn}", which has no cable in the spec`);
        }
      }
      if (n.portSecurity !== undefined) {   // {"p1": {"max": 2, "violation": "restrict"}}; see Switch in network.js
        if (!isObj(n.portSecurity)) err(`${p}.portSecurity`, `node "${n.name}": portSecurity must be an object like {"p1": {"max": 2, "violation": "protect"}}`);
        else for (const [pn, c] of Object.entries(n.portSecurity)) {
          const q = `${p}.portSecurity.${pn}`;
          if (!hasPort(pn)) err(q, `node "${n.name}": portSecurity names port "${pn}", which has no cable in the spec`);
          if (!isObj(c) || !Number.isInteger(c.max) || c.max < 1) err(q, `node "${n.name}": port ${pn} needs "max": a whole number of secured addresses, 1 or more`);
          else if (c.violation !== undefined && !["protect", "restrict", "shutdown"].includes(c.violation)) err(q, `node "${n.name}": port ${pn}: violation is "protect", "restrict" or "shutdown"`);
          if (isObj(c)) {   // enabled: false keeps the settings but turns the feature off; addresses: static secure MACs; sticky/stickyAddresses: learned and kept
            const macs = v => Array.isArray(v) && v.every(m => typeof m === "string" && /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(m)) && new Set(v).size === v.length;
            if (c.enabled !== undefined && typeof c.enabled !== "boolean") err(q, `node "${n.name}": port ${pn}: enabled is true or false`);
            if (c.sticky !== undefined && typeof c.sticky !== "boolean") err(q, `node "${n.name}": port ${pn}: sticky is true or false`);
            if (c.agingTime !== undefined && !(Number.isInteger(c.agingTime) && c.agingTime >= 1 && c.agingTime <= 1440)) err(q, `node "${n.name}": port ${pn}: agingTime is a whole number of minutes, 1 to 1440`);
            if (c.agingType !== undefined && !["absolute", "inactivity"].includes(c.agingType)) err(q, `node "${n.name}": port ${pn}: agingType is "absolute" or "inactivity"`);
            if (c.agingStatic !== undefined && typeof c.agingStatic !== "boolean") err(q, `node "${n.name}": port ${pn}: agingStatic is true or false`);
            for (const k of ["addresses", "stickyAddresses"]) if (c[k] !== undefined && !macs(c[k])) err(q, `node "${n.name}": port ${pn}: ${k} is a list of different lower-case MAC addresses like "02:00:00:00:00:01"`);
            if (c.stickyAddresses !== undefined && !c.sticky) err(q, `node "${n.name}": port ${pn}: stickyAddresses needs "sticky": true`);
            const held = new Set([...(c.addresses || []), ...(c.stickyAddresses || [])]);
            if (Number.isInteger(c.max) && held.size > c.max) err(q, `node "${n.name}": port ${pn}: ${held.size} secured addresses are named but max is ${c.max}`);
          }
        }
      }
      if (n.staticMacs !== undefined) {
        const ok = e => isObj(e) && typeof e.mac === "string" && /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(e.mac) && Number.isInteger(e.vlan) && e.vlan >= 1 && e.vlan <= 4094 && typeof e.port === "string";
        if (!Array.isArray(n.staticMacs) || !n.staticMacs.every(ok)) err(`${p}.staticMacs`, `node "${n.name}": staticMacs is a list like [{"mac": "02:00:00:00:00:01", "vlan": 1, "port": "p1"}]`);
        else for (const e of n.staticMacs) if (!hasPort(e.port) && !Object.hasOwn(n.channels || {}, e.port)) err(`${p}.staticMacs`, `node "${n.name}": the fixed MAC entry names port "${e.port}", which has no cable`);
      }
      if (n.dot1x !== undefined) dot1xProblems(n, hasPort, (key, message) => err(`${p}.dot1x${key}`, `node "${n.name}": ${message}`));
      if (n.errdisable !== undefined) {   // {"recovery": ["psecure-violation"], "interval": 300}: causes that come back by themselves (Switch.errdisable in network.js)
        const q = `${p}.errdisable`, e = n.errdisable;
        if (!isObj(e)) err(q, `node "${n.name}": errdisable must be an object like {"recovery": ["psecure-violation"], "interval": 300}`);
        else {
          if (e.recovery !== undefined && !(Array.isArray(e.recovery) && e.recovery.every(c => ERRDISABLE_CAUSES.includes(c)))) err(q, `node "${n.name}": errdisable.recovery lists causes from: ${ERRDISABLE_CAUSES.join(", ")}`);
          if (e.interval !== undefined && !(Number.isInteger(e.interval) && e.interval >= 30 && e.interval <= 86400)) err(q, `node "${n.name}": errdisable.interval is a whole number of seconds from 30 to 86400`);
        }
      }
      const priority = v => Number.isInteger(v) && v >= 1 && v <= 65535;
      if (n.lacpPriority !== undefined && !priority(n.lacpPriority)) err(p, "Use an LACP priority between 1 and 65535.");
      if (n.portOptions !== undefined) {
        const checks = {protected:v => v === true, portPriority:priority, linkType:v => ["shared","point-to-point"].includes(v), action:v => ["trap","shutdown"].includes(v)};
        if (!isObj(n.portOptions)) err(p, "Choose settings per switch port.");
        else for (const [port, opts] of Object.entries(n.portOptions)) {
          if (!(hasPort(port) || Object.hasOwn(n.channels || {},port)) || !isObj(opts) || Object.entries(opts).some(([k,v]) => !Object.hasOwn(checks,k) || !checks[k](v))) err(p, "Check the switch port settings for " + port);
        }
      }
      if (n.stormControl !== undefined) {   // {"p1": {"broadcast": {"rate": "100kbit", "burst": 400}}}; Police in link.js
        if (!isObj(n.stormControl)) err(`${p}.stormControl`, `node "${n.name}": stormControl must be an object like {"p1": {"broadcast": {"rate": "100kbit", "burst": 400}}}`);
        else for (const [pn, c] of Object.entries(n.stormControl)) {
          const q = `${p}.stormControl.${pn}`;
          if (!hasPort(pn)) err(q, `node "${n.name}": stormControl names port "${pn}", which has no cable in the spec`);
          const b = isObj(c) ? c.broadcast : undefined;
          if (isObj(b) && Object.keys(b).length === 1 && (Number.isInteger(b.pps) && b.pps > 0 && b.pps <= 1e9 || Number.isFinite(b.percent) && b.percent >= 0 && b.percent <= 100)) continue;
          let okRate = false; try { okRate = isObj(b) && b.percent === undefined && b.pps === undefined && parseRate(b.rate) > 0; } catch {}
          if (!isObj(c) || !isObj(b) || !okRate || !(Number.isFinite(b.burst) && b.burst > 0)) err(q, `node "${n.name}": port ${pn} needs "broadcast": {"rate": "100kbit", "burst": bytes} (rate like 100kbit or bits per second; burst in bytes, above 0)`);
        }
      }
      if (n.channels !== undefined) {   // port-channels (LACP): {"Po1": {"ports": ["p3", "p4"], "rate": "slow"|"fast"}}; engine/src/lacp.js
        const cabled = new Set([...mp, ...(Array.isArray(spec.links) ? spec.links : []).flatMap(l => Array.isArray(l) ? l.slice(0, 2) : []).filter(e => typeof e === "string" && e.startsWith(n.name + ":")).map(e => e.slice(n.name.length + 1))]);
        const used = new Set();
        if (!isObj(n.channels)) err(`${p}.channels`, `node "${n.name}": channels must be an object like {"Po1": {"ports": ["p3", "p4"]}}`);
        else for (const [cn, c] of Object.entries(n.channels)) {
          const q = `${p}.channels.${cn}`;
          if (!isObj(c) || !Array.isArray(c.ports) || !c.ports.every(x => typeof x === "string")) { err(q, `node "${n.name}": channel ${cn} needs "ports": a list of port names`); continue; }
          if (c.rate !== undefined && !["slow", "fast"].includes(c.rate)) err(`${q}.rate`, `node "${n.name}": channel ${cn}: rate must be "slow" (LACPDU every 30 s) or "fast" (every 1 s)`);
          if (c.mode !== undefined && !["active", "passive", "on", "desirable", "auto"].includes(c.mode)) err(`${q}.mode`, `node "${n.name}": channel ${cn}: mode is "active" (sends LACPDUs, the default), "on" (no negotiation) or "passive" (answers only; two passive ends never bundle), or for PAgP "desirable" or "auto"`);
          if (c.nonSilent !== undefined && (typeof c.nonSilent !== "boolean" || !["desirable", "auto"].includes(c.mode))) err(`${q}.nonSilent`, `node "${n.name}": channel ${cn}: nonSilent is true or false, for mode desirable or auto`);
          for (const k of Object.keys(c)) if (!["ports", "rate", "mode", "nonSilent"].includes(k)) warn(`${q}.${k}`, `node "${n.name}": channel ${cn}: unknown key "${k}" (ignored)`);
          if (cabled.has(cn)) err(q, `node "${n.name}": channel name "${cn}" is also a cabled port`);
          for (const x of c.ports) {
            if (!cabled.has(x)) err(`${q}.ports`, `node "${n.name}": channel ${cn}: port ${x} has no cable`);
            if (used.has(x)) err(`${q}.ports`, `node "${n.name}": port ${x} is in two channels`);
            used.add(x);
          }
        }
      }
      if (n.channelProtocol !== undefined && !(isObj(n.channelProtocol) && Object.values(n.channelProtocol).every(v => ["lacp", "pagp"].includes(v)))) err(`${p}.channelProtocol`, `node "${n.name}": channelProtocol names "lacp" or "pagp" for a port`);
      if (n.monitor !== undefined) {   // port mirroring: {"1": {"destination": "p3", "sources": {"p1": "both", "p2": "rx"}}}; Switch._setupMonitor
        const physicalPorts = new Set([...mp, ...(Array.isArray(spec.links) ? spec.links : []).flatMap(l => Array.isArray(l) ? l.slice(0, 2) : []).filter(e => typeof e === "string" && e.startsWith(n.name + ":")).map(e => e.slice(n.name.length + 1))]);
        const chPorts = new Set(Object.values(isObj(n.channels) ? n.channels : {}).flatMap(c => isObj(c) && Array.isArray(c.ports) ? c.ports : []));
        const dests = new Set(), srcs = new Set();
        if (!isObj(n.monitor)) err(`${p}.monitor`, `node "${n.name}": monitor must be an object like {"1": {"destination": "p3", "sources": {"p1": "both"}}}`);
        else for (const [sn, s] of Object.entries(n.monitor)) {
          const q = `${p}.monitor.${sn}`;
          if (!/^\d+$/.test(sn)) err(q, `node "${n.name}": monitor session "${sn}": the session id is a number`);
          if (!isObj(s) || (s.destination !== undefined && typeof s.destination !== "string") || !isObj(s.sources)) { err(q, `node "${n.name}": monitor session ${sn} needs a list of source ports and an optional destination port`); continue; }
          for (const k of Object.keys(s)) if (!["destination", "sources"].includes(k)) warn(`${q}.${k}`, `node "${n.name}": monitor session ${sn}: unknown key "${k}" (ignored)`);
          if (s.destination !== undefined) {
            if (!physicalPorts.has(s.destination) || chPorts.has(s.destination)) err(`${q}.destination`, `node "${n.name}": monitor session ${sn}: destination ${s.destination} must be a physical port that is not in a channel`);
            if (dests.has(s.destination)) err(`${q}.destination`, `node "${n.name}": port ${s.destination} is the destination of two monitor sessions`);
            dests.add(s.destination);
          }
          for (const [port, dir] of Object.entries(s.sources)) {
            if (!physicalPorts.has(port) && !Object.hasOwn(n.channels || {}, port)) err(`${q}.sources.${port}`, `node "${n.name}": monitor session ${sn}: source ${port} must be a switch port or port-channel`);
            if (!["rx", "tx", "both"].includes(dir)) err(`${q}.sources.${port}`, `node "${n.name}": monitor session ${sn}: direction of ${port} is "rx", "tx" or "both"`);
            if (port === s.destination) err(`${q}.sources.${port}`, `node "${n.name}": monitor session ${sn}: ${port} is both source and destination`);
            srcs.add(port);
          }
        }
        for (const d of dests) if (srcs.has(d)) err(`${p}.monitor`, `node "${n.name}": port ${d} cannot be a monitor destination and a monitor source`);
      }
      if (!names.length) {
        for (const k of ["routes", "gw", "services"]) if (n[k] !== undefined && !(k === "gw" && n.model)) err(`${p}.${k}`, `node "${n.name}": a switch needs a Layer 3 interface before it can have ${k}`);
      }
      // Layer 3 switch: check SVI names and VLAN membership.

      const carried = new Set(); for (const c of Object.values(isObj(n.vlans) ? n.vlans : {})) if (isObj(c))
        for (const v of [c.access, ...(Array.isArray(c.trunk) ? c.trunk : c.trunk === "all" ? Array.from({length: 4094}, (_, i) => i + 1) : []), ...(c.trunk === undefined ? [c.native] : [])]) if (v !== undefined && v !== null) carried.add(v);
      for (const x of names) {
        const m = x.match(/^vlan(\d+)$/);
        if (loopback(x)) continue;
        if (!m) {   // a routed port (`no switchport`): a physical port that is an IP interface and no longer a bridge port
          if (isObj(n.vlans) && x in n.vlans) err(`${p}.ifaces.${x}`, `node "${n.name}": ${x} is a routed port (it has an address): it cannot also have a "vlans" access or trunk setting`);
          if (isObj(n.channels) && Object.values(n.channels).some(c => isObj(c) && Array.isArray(c.ports) && c.ports.includes(x))) err(`${p}.ifaces.${x}`, `node "${n.name}": ${x} is a routed port: it cannot be a member of a channel`);
          if (n.model && !mp.includes(x)) err(`${p}.ifaces.${x}`, `node "${n.name}": "${x}" is not a port of model ${n.model} (its ports: ${portSummary(n.model, n)})`);
          else if (!hasPort(x)) err(`${p}.ifaces.${x}`, `node "${n.name}": "${x}" is neither a VLAN interface (vlanN) nor a cabled port: a routed port needs a cable in links`);
          if (x.length > 15 && !n.model) warn(`${p}.ifaces.${x}`, `node "${n.name}": Linux interface names are at most 15 characters ("${x}")`);
          continue;
        }
        if (!(+m[1] >= 1 && +m[1] <= 4094)) err(`${p}.ifaces.${x}`, `node "${n.name}": ${x}: VLAN ${m[1]} is not 1-4094`);
        else if (!n.model && !isObj(n.vlans)) err(`${p}.ifaces.${x}`, `node "${n.name}": SVIs need a VLAN-aware switch (add "vlans")`);
        else if (!n.model && !carried.has(+m[1])) warn(`${p}.ifaces.${x}`, `node "${n.name}": no port carries VLAN ${m[1]}, so ${x} can't reach anyone`);
      }
    }
    if (n.ifaces !== undefined && !isObj(n.ifaces)) err(`${p}.ifaces`, `node "${n.name}": ifaces must map interface name to "a.b.c.d/len"`);
    const nets = [];
    for (const [ifn, cidr] of Object.entries(isObj(n.ifaces) ? n.ifaces : {})) {
      if (ambiguousIfname(ifn)) warn(`${p}.ifaces.${ifn}`, `node "${n.name}": interface name "${ifn}" reads as \`ip link\` keyword "${ambiguousIfname(ifn)}": the Linux validators can't build it (use e.g. eth0)`);
      if (cidr === "negotiated" && n.kind === "router" && isObj(n.dialers) && ifn in n.dialers) continue;   // the address comes from PPP (pppoe.js)
      if (cidr === "dhcp" || cidr === null) continue;   // null: the interface exists (it is cabled) and has no address
      if (!isCidr(cidr)) { err(`${p}.ifaces.${ifn}`, `node "${n.name}": "${cidr}" is not an address like 10.0.0.1/24`); continue; }
      nets.push(parseCidr(cidr));
    }
    if (n.secondary !== undefined) nets.push(...checkSecondary(n, p, err));
    const reachable = via => nets.some(c => inSubnet(via, c.net, c.mask));
    if (n.gw !== undefined && n.gw !== null) {
      if (!isIp(n.gw)) err(`${p}.gw`, `node "${n.name}": gateway "${n.gw}" is not an IPv4 address`);
      else if (nets.length && !reachable(n.gw)) (n.kind === "router" || n.kind === "switch" ? warn : err)(`${p}.gw`, `node "${n.name}": gateway ${n.gw} is not on any of its subnets`);
    }
    if (n.routes !== undefined) {
      if (!Array.isArray(n.routes)) err(`${p}.routes`, `node "${n.name}": routes must be a list of ["dst/len", "via"]`);
      else n.routes.forEach((r, j) => {
        const rp = `${p}.routes[${j}]`;
        if (!Array.isArray(r) || r.length < 2 || r.length > 4) return err(rp, "A route has a prefix, next hop or exit interface, an optional distance (null for the default) and, after a next hop, an optional exit interface");
        if (r.length >= 3 && !(r[2] === null && r.length === 4) && !(Number.isInteger(r[2]) && r[2] >= 1 && r[2] <= 254)) err(rp, "Route distance must be 1 to 254");
        const isPort = x => Object.hasOwn(n.ifaces || {}, x) || nodeModelPorts(n).some(port => port.name === x);   // it may have no address yet
        if (r.length === 4 && !(isIp(r[1]) && typeof r[3] === "string" && isPort(r[3]))) return err(rp, "A route with an exit interface needs a next hop address and one of the node's interfaces as the fourth entry");
        if (r.length === 4 && isCidr(n.ifaces?.[r[3]] || "")) { if (![n.ifaces[r[3]], ...(Array.isArray(n.secondary?.[r[3]]) ? n.secondary[r[3]] : [])].some(c => isCidr(c) && inSubnet(r[1], parseCidr(c).net, parseCidr(c).mask))) err(rp, `node "${n.name}": next hop ${r[1]} is not on the subnet of ${r[3]}`); }
        if (!isCidr(r[0])) err(rp, `node "${n.name}": route destination "${r[0]}" is not like 10.1.0.0/24`);
        if (!isIp(r[1])) {
          if (typeof r[1] !== "string" || !isPort(r[1])) err(rp, "An exit route needs one of the node's interfaces");
        } else if (nets.length && !reachable(r[1]) && !callerAddress(n, r[1])) {
          // a router or switch keeps such a route and installs it once another route, or an address, reaches the next hop
          (n.kind === "router" || n.kind === "switch" ? warn : err)(rp, `node "${n.name}": next hop ${r[1]} is not on any of its subnets`);
        }
      });
    }
    for (const w of wanProblems(n)) err(`${p}.${w.key}`, `node "${n.name}": ${w.message}`);
    checkIpv6(n, p, err, warn);
    checkRa(n, p, err);
    if (n.dhcp6 !== undefined) checkDhcp6(n, p, err);
    if (n.dhcp6Pools !== undefined) checkDhcp6Pools(n, p, err);
    if (n.pendingPools !== undefined) checkPendingPools(n.pendingPools, p + ".pendingPools", err);
    if (n.pendingOspf !== undefined) {
      if (n.ospf !== undefined) err(p, "Only one OSPF process can be configured.");
      checkOspf({...n, ospf: n.pendingOspf}, p, err, true);
    }
    if (n.ospf !== undefined) checkOspf(n, p, err);
    if (n.routeNames !== undefined && !(Array.isArray(n.routeNames) && n.routeNames.every(r => Array.isArray(r) && r.length === 3 && r.every(x => typeof x === "string" && /^\S+$/.test(x))))) err(p, "Each route label needs a prefix, next hop and one word.");
    if (n.defaultGateway !== undefined && !isIp(n.defaultGateway)) err(p, "The default gateway is an IPv4 address.");
    if (n.dhcpDisabled !== undefined && n.dhcpDisabled !== true) err(p, "Use true to turn off DHCP.");
    if (n.channelBalance !== undefined && !/^(src|dst|src-dst)-(mac|ip)$/.test(n.channelBalance)) err(p, "Choose source, destination or both addresses.");
    for (const o of [n.ospf6, n.pendingOspf6]) if (o?.defaultOriginate !== undefined && !["always", "conditional"].includes(o.defaultOriginate)) err(p, "Choose always or conditional for default route advertisements.");
    if (n.pendingOspf6 !== undefined) {
      if (n.ospf6 !== undefined) err(p, "Only one OSPFv3 process can be configured.");
      checkPendingOspf6(n, p, err);
    }
    if (n.ospfInterfaces !== undefined) checkOspfWaiting(n, p, err);
    if (n.bgp !== undefined) checkBgp(n, p, err);
    if (n.eigrp !== undefined) checkEigrp(n, p, err);
    if (n.rip !== undefined) checkRip(n, p, err);
    if (n.ripng !== undefined) checkRipng(n, p, err);
    if (n.ospf6 !== undefined) checkOspf6(n, p, err);
    if (n.subifVlan !== undefined) {   // a subinterface carries the VLAN its name ends in unless this says otherwise
      const vids = isObj(n.subifVlan) && Object.entries(n.subifVlan);
      const vlanOf = x => `${x.slice(0, x.lastIndexOf("."))}|${n.subifVlan[x] ?? +x.slice(x.lastIndexOf(".") + 1)}`;
      if (!vids || vids.some(([x, v]) => !/\.\d+$/.test(x) || !Object.hasOwn(n.ifaces || {}, x) || !(Number.isInteger(v) && v >= 0 && v <= 4094))) err(p+".subifVlan", `node "${n.name}": subifVlan is {"subinterface": VLAN 1-4094} for subinterfaces in ifaces`);
      else { const all = Object.keys(n.ifaces).filter(x => /\.\d+$/.test(x) && n.subifVlan[x] !== 0).map(vlanOf); if (new Set(all).size !== all.length) err(p+".subifVlan", `node "${n.name}": two subinterfaces of one port carry the same VLAN`); }
    }
    if (n.nativeSubinterfaces !== undefined) {
      const a = n.nativeSubinterfaces;
      if (!Array.isArray(a) || a.some(x => typeof x !== "string" || !/\.\d+$/.test(x) || !Object.hasOwn(n.ifaces || {},x)) || new Set(a.map(x => x.slice(0,x.lastIndexOf(".")))).size !== a.length)
        err(p+".nativeSubinterfaces","Choose one native subinterface per physical interface");
    }
    if (n.lldpPorts !== undefined && (!isObj(n.lldpPorts) || Object.entries(n.lldpPorts).some(([port,v]) => !hasPort(port) || !Array.isArray(v) || v.some(d => !["transmit","receive"].includes(d))))) err(p+".lldpPorts","LLDP sending and receiving are turned off on single cabled ports (not on a port-channel)");
    if (n.lldp !== undefined) checkLldp(n, p, err);
    if (n.cdp !== undefined) checkCdp(n, p, err);
    if (n.pendingVrrp !== undefined) checkVrrp({...n, vrrp: n.pendingVrrp}, p, err, true);
    if (n.vrrp !== undefined) checkVrrp(n, p, err);
    if (n.pendingHsrp !== undefined) checkHsrp(n, p, err, true);
    if (n.hsrp !== undefined) checkHsrp(n, p, err);
    for (const [key, message] of iotProblems(n)) err(`${p}.iot${key && `.${key}`}`, `node "${n.name}": ${message}`);
    if (n.telephony !== undefined) checkTelephony(n, p, err);
    if (n.tunnels !== undefined && n.kind === "router") checkTunnels(n, p, err);
    if (n.kind === "router") checkTunnelLimits(n, p, err);
    if (n.crypto !== undefined && n.kind === "router") checkCrypto(n, p, err);
    if (n.acl !== undefined) checkAcl(n, p, err);
    if (n.acl6 !== undefined) checkAcl(n, p, err, "acl6");
    if (n.qos !== undefined && n.kind === "router") checkQos(n, p, err);
    if (n.nat !== undefined) checkNat(n, p, err, warn);
    if (n.firewall !== undefined) checkFirewall(n, p, err);
    const leftover = layer2Warning(n, spec);
    if (leftover) warnings.push({path: p, message: leftover, plain: true});   // plain: already names the device, shown as it is
    nativeNotAllowed(n, p, spec, warnings);
    if (isLayer2(n)) for (const k of ["ipv6UnicastRouting", "ra", "ospf", "rip", "eigrp", "hsrp", "vrrp", "services"]) if (n[k] !== undefined && !(k === "services" && !n.services?.dhcp))
      err(`${p}.${k}`, `node "${n.name}": ${n.model} is a switch that works at layer 2 only: routing, backup gateways and DHCP pools need an L3-24 switch or a router`);
    if (n.kind === "switch" && isObj(n.services)) for (const k of Object.keys(n.services)) if (!["dhcpRelay", "dhcp", "dhcpExcluded", "dhcpPing"].includes(k))
      err(`${p}.services.${k}`, `node "${n.name}": a switch can serve or relay DHCP; it runs no "${k}" service`);
    if (isObj(n.services)) for (const [key, msg] of netmgmtProblems(n)) err(`${p}.services.${key}`, `node "${n.name}": ${msg}`);
    if (isObj(n.services) && n.services.multicast !== undefined) {
      const g = n.services.multicast;
      if (!["host", "server"].includes(n.kind)) err(`${p}.services.multicast`, `node "${n.name}": only a PC or server joins multicast groups`);
      else if (!Array.isArray(g) || new Set(g).size !== g.length) err(`${p}.services.multicast`, `node "${n.name}": multicast is a list of different group addresses, like ["239.1.1.1"]`);
      else for (const group of g) if (groupProblem(group)) err(`${p}.services.multicast`, `node "${n.name}": ${groupProblem(group)}`);
    }
    if (n.services !== undefined) {
      if (!isObj(n.services)) err(`${p}.services`, `node "${n.name}": services must be an object`);
      else if (n.services.dns !== undefined && !(isObj(n.services.dns) && Object.values(n.services.dns).every(a => isIp(a) || isIp6(a))))
        err(`${p}.services.dns`, `node "${n.name}": dns must map names to IPv4 or IPv6 addresses`);
      for (const [key, message] of serviceProblems(n)) err(`${p}.services.${key}`, `node "${n.name}": ${message}`);
      if (isObj(n.services) && n.services.dnsRecords !== undefined) {
        if (n.services.dns === undefined) err(`${p}.services.dnsRecords`, `node "${n.name}": dnsRecords are answered by the DNS server, so services.dns is needed too`);
        for (const [i, message] of recordProblems(n.services.dnsRecords, n.services)) err(`${p}.services.dnsRecords${i === null ? "" : `[${i}]`}`, `node "${n.name}": ${message}`);
      }
      if (isObj(n.services) && n.services.tcp !== undefined) {
        const t = n.services.tcp;
        if (!isObj(t) || !Object.entries(t).every(([port, kind]) => /^[0-9]{1,5}$/.test(port) && ["echo", "discard", "quickack", "http", "https", "slow", "dialog"].includes(kind)))
          err(`${p}.services.tcp`, `On ${n.name}, give each TCP service a port number and choose echo, discard, slow, dialog, HTTP or HTTPS.`);
      }
      if (isObj(n.services) && n.services.http !== undefined && !(isObj(n.services.http) && Object.entries(n.services.http).every(([path, body]) => path.startsWith("/") && typeof body === "string")))
        err(`${p}.services.http`, `node "${n.name}": http maps a path starting with / to the page text`);
      if (isObj(n.services) && n.services.certificate !== undefined && !(typeof n.services.certificate === "string" && /^[A-Za-z0-9*._-]{1,64}$/.test(n.services.certificate)))
        err(`${p}.services.certificate`, `node "${n.name}": certificate is the name on the server's certificate, like www.school.lan`);
      if (isObj(n.services) && n.services.ntp !== undefined && !(Number.isInteger(n.services.ntp) && n.services.ntp >= 1 && n.services.ntp <= 15)) err(`${p}.services.ntp`, `node "${n.name}": ntp is a stratum from 1 to 15`);
      if (isObj(n.services) && n.services.syslog !== undefined && typeof n.services.syslog !== "boolean") err(`${p}.services.syslog`, `node "${n.name}": syslog is true or false`);
      if (isObj(n.services) && n.services.dhcpRelayTrustAll !== undefined && (n.services.dhcpRelayTrustAll !== true || n.kind !== "router")) err(`${p}.services.dhcpRelayTrustAll`, `node "${n.name}": dhcpRelayTrustAll is true, on a router (it accepts DHCP messages that carry option 82 with giaddr 0.0.0.0)`);
      if (isObj(n.services) && n.services.dhcpRelayTrusted !== undefined) {
        const t = n.services.dhcpRelayTrusted;
        if (n.kind !== "router" || !(Array.isArray(t) && t.length && t.every(x => typeof x === "string" && isObj(n.ifaces) && x in n.ifaces)))
          err(`${p}.services.dhcpRelayTrusted`, `node "${n.name}": dhcpRelayTrusted lists the router's own interfaces (like ["eth0"]) that accept DHCP messages carrying option 82 with giaddr 0.0.0.0`);
      }
      for (const [service, check] of [["ftp", validFtp], ["mail", validMail]]) {
        const config = n.services?.[service];
        if (config !== undefined && (!["host", "server"].includes(n.kind) || !isObj(config) || !check(config)))
          err(`${p}.services.${service}`, "Use a host or server with valid accounts and passwords");
      }
      if (n.services?.tacacs !== undefined && (n.kind !== "server" || !radiusService(n.services.tacacs)))
        err(`${p}.services.tacacs`, "TACACS+ requires a server with client IPv4 addresses and keys, and usernames and passwords.");
      if (n.services?.radius !== undefined && (n.kind !== "server" || !radiusService(n.services.radius)))
        err(`${p}.services.radius`, "RADIUS requires a server with client IPv4 addresses and secrets, and usernames and passwords.");
      const tftp = n.services?.tftp;
      if (tftp !== undefined && (!["host", "server"].includes(n.kind) || !isObj(tftp) ||
          Object.keys(tftp).some(k => k !== "files" && k !== "enabled") ||
          (tftp.enabled !== undefined && tftp.enabled !== false) || (tftp.files !== undefined && !validFiles(tftp.files))))
        err(`${p}.services.tftp`, "TFTP on a host or server takes a file list and an optional enabled: false setting");
      if (n.services?.dhcpPing !== undefined && !(Number.isInteger(n.services.dhcpPing) && n.services.dhcpPing >= 0 && n.services.dhcpPing <= 10))
        err(p + ".services.dhcpPing", "The DHCP server sends 0 to 10 checks before it offers an address (0 turns the check off)");
      const excluded = n.services?.dhcpExcluded;
      if (excluded !== undefined && (!Array.isArray(excluded) || !excluded.length || !excluded.every(r =>
        Array.isArray(r) && r.length === 2 && r.every(isIp) && ipToInt(r[0]) <= ipToInt(r[1]))))
        err(p + ".services.dhcpExcluded", "DHCP exclusions list inclusive [first, last] IPv4 ranges in ascending order");
      if (isObj(n.services) && n.services.dhcp !== undefined) {
        const d = n.services.dhcp;
        if (!isObj(d) || !Array.isArray(d.range) || d.range.length !== 2 || !d.range.every(isIp)) err(`${p}.services.dhcp`, `node "${n.name}": dhcp needs range: ["first", "last"]`);
        else {
          if (nets.length && !reachable(d.range[0]) && d.mask === undefined) err(`${p}.services.dhcp.range`, `node "${n.name}": DHCP range is on none of its subnets`);
          if (d.pools !== undefined && !Array.isArray(d.pools)) err(`${p}.services.dhcp.pools`, `node "${n.name}": pools is a list of {range, mask?, router?, dns?, lease?, name?}`);
          const names = new Set();
          [d, ...(Array.isArray(d.pools) ? d.pools : [])].forEach((q, k) => {
            const qp = k ? `${p}.services.dhcp.pools[${k - 1}]` : `${p}.services.dhcp`;
            if (!isObj(q) || !Array.isArray(q.range) || q.range.length !== 2 || !q.range.every(isIp)) return err(qp, `node "${n.name}": a DHCP pool needs range: ["first", "last"]`);
            if (ipToInt(q.range[0]) > ipToInt(q.range[1])) err(`${qp}.range`, `node "${n.name}": the first address of a DHCP range must not come after the last`);
            if (q.mask !== undefined && !(isIp(q.mask) && /^1*0*$/.test(ipToInt(q.mask).toString(2).padStart(32, "0")))) err(`${qp}.mask`, `node "${n.name}": mask must be a contiguous netmask like 255.255.255.0`);
            if (q.lease !== undefined && !(Number.isInteger(q.lease) && q.lease >= 1 && q.lease <= 4294967295)) err(`${qp}.lease`, `node "${n.name}": lease is a whole number of seconds, 1 or more`);
            if (q.domain !== undefined && !(typeof q.domain === "string" && /^[A-Za-z0-9][\w.-]*$/.test(q.domain))) err(`${qp}.domain`, `node "${n.name}": domain is a name like example.com`);
            for (const f of ["router", "dns", "option150"]) if (q[f] !== undefined && !isIp(q[f])) err(`${qp}.${f}`, `node "${n.name}": ${f} must be an IPv4 address`);
            if (q.name !== undefined) {
              if (typeof q.name !== "string" || !/^[A-Za-z0-9][\w.-]*$/.test(q.name)) err(`${qp}.name`, `node "${n.name}": a pool name is letters, digits, "-", "_" or "."`);
              else if (names.has(q.name)) err(`${qp}.name`, `node "${n.name}": two DHCP pools are named "${q.name}"`);
              names.add(q.name);
            }
          });
        }
      }
      if (isObj(n.services) && n.services.dhcpRelay !== undefined) {
        const r = n.services.dhcpRelay, rp = `${p}.services.dhcpRelay`, own = x => isObj(n.ifaces) && x in n.ifaces;
        if (!isObj(r) || (r.server === undefined) === (r.helpers === undefined)) err(rp, `node "${n.name}": dhcpRelay needs either server: "a.b.c.d" (with optional clients) or helpers: {"eth0": ["a.b.c.d"]}`);
        else if (r.server !== undefined && !isIp(r.server)) err(rp, `node "${n.name}": dhcpRelay needs server: "a.b.c.d"`);
        else if (r.helpers !== undefined && (!isObj(r.helpers) || !Object.keys(r.helpers).length || !Object.entries(r.helpers).every(([i, l]) => own(i) && Array.isArray(l) && l.length && l.every(isIp))))
          err(`${rp}.helpers`, `node "${n.name}": helpers maps each of its own interfaces to a list of server addresses`);
        else if (r.clients !== undefined && !(Array.isArray(r.clients) && r.clients.every(own)))
          err(`${rp}.clients`, `node "${n.name}": clients must list its own interfaces`);
        else if (r.helpers !== undefined && r.clients !== undefined) err(`${rp}.clients`, `node "${n.name}": clients goes with server; with helpers the interfaces are its keys`);
        else if (n.services.dhcp !== undefined && r.helpers === undefined && r.clients === undefined)
          err(rp, `node "${n.name}": a device that serves DHCP and relays it must say which interfaces relay (clients or helpers), so its own LANs keep being served`);
      }
    }
    if (n.nameServer !== undefined && !isIp(n.nameServer)) err(`${p}.nameServer`, `node "${n.name}": nameServer must be an IPv4 address`);
  });

  const cabled = new Set();
  (Array.isArray(spec.links) ? spec.links : []).forEach((l, i) => {
    const p = `$.links[${i}]`;
    if (!Array.isArray(l) || l.length < 2 || l.length > 4) return err(p, `a link is ["node:iface", "node:iface", delayMs?, {shape?, shapeBack?, loss?, lossBack?}?]`);
    if (l.length >= 3 && !(typeof l[2] === "number" && l[2] >= 0)) err(`${p}[2]`, "delay must be a number of milliseconds ≥ 0");
    if (l.length === 4) {
      if (!isObj(l[3])) err(`${p}[3]`, "link options must be an object");
      else for (const [k, v] of Object.entries(l[3])) {
        if (k === "loss" || k === "lossBack") {   // {toBad, toGood, inBad, inGood}, each 0 or 1: see LossModel in link.js
          if (!isObj(v) || !["toBad", "toGood", "inBad", "inGood"].every(f => v[f] === 0 || v[f] === 1)) err(`${p}[3].${k}`, `${k} is {toBad, toGood, inBad, inGood}, each 0 or 1 (Linux's random loss cannot be matched exactly)`);
          else if (l[3][k === "loss" ? "shape" : "shapeBack"]) err(`${p}[3].${k}`, `${k} and ${k === "loss" ? "shape" : "shapeBack"} are on the same link end: Linux has one root qdisc there`);
          continue;
        }
        if (k === "cable") { if (!CABLES.includes(v)) err(`${p}[3].cable`, `cable must be one of ${CABLES.map(c => `"${c}"`).join(", ")}, not ${JSON.stringify(v)}`); continue; }
        if (DETAIL_KEYS.includes(k)) continue;   // checked against the ports below (cable.js)
        if (k === "dce") { if (typeof v !== "string" || v.split(":").length !== 2) err(`${p}[3].dce`, `dce names the DCE end of a serial cable, like "R1:s0/0/0"`); continue; }
        if (!["shape", "shapeBack"].includes(k)) { warn(`${p}[3].${k}`, `unknown link option "${k}" (ignored)`); continue; }
        if (!isObj(v)) { err(`${p}[3].${k}`, `${k} is {rate, burst, limit}`); continue; }
        try { parseRate(v.rate); } catch (e) { err(`${p}[3].${k}.rate`, e.message); }
        for (const b of ["burst", "limit"]) if (!(Number.isInteger(v[b]) && v[b] > 0)) err(`${p}[3].${k}.${b}`, `${b} must be a positive number of bytes`);
      }
    }
    for (const ref of l.slice(0, 2)) {
      if (typeof ref !== "string" || ref.split(":").length !== 2) { err(p, `"${ref}" is not "node:iface"`); continue; }
      const [node, ifn] = ref.split(":"); const n = ifaces.get(node);
      if (!n) { err(p, `no node named "${node}"`); continue; }
      if (n.virtual.has(ifn) && /^Loopback/.test(ifn)) { err(p, "A loopback cannot take a cable"); continue; }
      if (n.virtual.has(ifn)) { err(p, `${node}:${ifn} is a virtual interface (${n.kind === "switch" ? "an SVI" : "a VLAN subinterface"}); cable ${n.kind === "switch" ? "a switch port" : ifn.match(SUBIF_RE)[1]} instead`); continue; }
      if (n.model && !n.ifaces.has(ifn)) { err(p, `${node} has no port "${ifn}": a ${n.model} has ${portSummary(n.model)}`); continue; }
      if (n.kind !== "switch" && n.kind !== "hub" && n.kind !== "cloud" && !n.ifaces.has(ifn)) err(p, `${node} has no interface "${ifn}" (it has ${[...n.ifaces].join(", ") || "none"})`);
      if (n.kind === "switch" && ambiguousIfname(ifn)) warn(p, `${node}: port name "${ifn}" reads as \`ip link\` keyword "${ambiguousIfname(ifn)}": the Linux validators can't build it (use e.g. p1)`);
      if (isTunnelName(ifn) && n.kind === "router") err(p, `${ref} is a tunnel interface: it takes no cable`);
      if (/^Dialer\d+$/.test(ifn) && n.kind === "router") err(p, `${ref} is a dialer interface: it takes no cable`);
      if (cabled.has(ref)) err(p, `${ref} is cabled twice`);
      cabled.add(ref);
    }
    // the cable against its two ports (cable.js): media that do not fit are errors; a wrong copper cable or a serial line that cannot come up is a warning (the link loads, down)
    const nodeOf = ref => typeof ref === "string" ? (Array.isArray(spec.nodes) ? spec.nodes : []).find(x => isObj(x) && x.name === ref.split(":")[0]) : null;
    const [na, nb] = [nodeOf(l[0]), nodeOf(l[1])];
    if (na && nb && typeof l[0] === "string" && typeof l[1] === "string" && (l[3] === undefined || isObj(l[3])) && CABLES.includes(l[3]?.cable ?? "auto")) {
      const info = analyzeCable({ref: l[0], node: na}, {ref: l[1], node: nb}, l[3] || {});
      for (const m of info.errors) err(l[3]?.cable !== undefined ? `${p}[3].cable` : p, m);
      for (const m of info.warnings) warn(p, m);
      if (info.reason) warn(l[3]?.cable !== undefined ? `${p}[3].cable` : p, `${info.reason} (the link loads and stays down)`);
    }
  });
  checkConsoles(spec, err);
  return {ok: !errors.length, errors, warnings};
}

/** Actions: each entry runs on a cold network (caches flushed). Features register theirs here. */
/** The PC or server an IGMP action names, and the interface it uses (`iface`, else its first addressed one). */
function multicastHost(net, a) {
  const n = stackOf(net, a.src), bad = groupProblem(a.group);
  if (bad) throw new Error(bad);
  if (!n.sendGroup || !["host", "server"].includes(n.kind)) throw new Error(`${a.src} is not a PC or server`);
  if (a.iface && !n.ifaces[a.iface]) throw new Error(`${a.src} has no interface ${a.iface}`);
  return [n, a.iface || groupInterface(n)];
}
export const ACTIONS = {
  // ping, traceroute and the tcp action take a host name for `dst`: the client asks its name server first (a real DNS query, UDP 53)
  speedtest: {required: ["src", "dst"], run: (net, a) => byName(net, a.src, a.dst, ip => speedTest(net, a.src, ip, {bytes: a.size}))},
  ping: {required: ["src", "dst"], run: (net, a) => byName(net, a.src, a.dst, ip => ping(net, a.src, ip, {ttl: a.ttl ?? 64, timeout: a.timeout ?? 2, size: a.size, source: a.source, df: a.df, iface: a.iface}))},
  // Give a running node one more IPv6 address (like `ip addr add`); with `dad` on it is probed first and a duplicate is not used.
  addr6: {required: ["src", "iface", "address"], run: (net, a) => {
    const n = net.node(a.src); if (!n.v6) throw new Error(`${a.src} has no IPv6`);
    if (!n.ifaces[a.iface]) throw new Error(`${a.src} has no interface ${a.iface}`);
    return {added: n.v6.addAddress(a.iface, a.address), address: a.address};
  }},
  traceroute: {required: ["src", "dst"], run: (net, a) => byName(net, a.src, a.dst, ip => traceroute(net, a.src, ip, {maxHops: a.maxHops ?? 8, source: a.source, iface: a.iface}))},
  // One DNS query; `server` defaults to the client's own name server (nameServer, else the one DHCP gave it)
  dns: {required: ["src", "name"], run: (net, a) => {
    const server = a.server ?? stackOf(net, a.src).nameServers?.()[0];
    if (!server) return {ok: false, error: "no name server configured (ip name-server A.B.C.D, or take one from DHCP)"};
    if (a.type) return dns(net, a.src, server, a.name, {type: a.type});
    const r = dns(net, a.src, server, a.name);   // a plain lookup answers with the address alone; asking for a type brings the records
    return r.ok ? {ok: true, from: r.from, answer: r.answer ?? null} : r;
  }},
  // nslookup: the same query as a lookup result {ok, name, address, server, error?}; with `server` it asks that one, else the client's name servers
  nslookup: {required: ["src", "name"], run: (net, a) => {
    // an address is looked up in reverse (its PTR record)
    const type = a.type ?? (isIp(a.name) || isIp6(a.name) ? "PTR" : undefined);
    if (a.server === undefined && !type) return resolve(net, a.src, a.name);
    const server = a.server ?? stackOf(net, a.src).nameServers?.()[0];
    if (!server) return {ok: false, name: a.name, error: "no name server configured (ip name-server A.B.C.D, or take one from DHCP)"};
    const name = type === "PTR" && (isIp(a.name) || isIp6(a.name)) ? reverseName(a.name) : a.name;
    const node = stackOf(net, a.src);
    let r;
    if (node.owns(server) && node.services.dns) { const reply = node.dnsAnswer(name, type ?? "A"); r = {ok: true, answer: reply.a, rcode: reply.rcode, records: reply.records}; }
    else r = dns(net, a.src, server, name, type ? {type} : {});
    if (!r.ok) return {ok: false, name, server, error: `name server ${server} did not answer${r.error && r.error !== "timeout" ? ` (${r.error})` : ""}`};
    if (!type) return addressResult(a.name, server, r);
    if (r.rcode === "NXDOMAIN") return {ok: false, name, server, error: `${name}: unknown host (name server ${server} has no such name)`};
    if (!r.records.some(x => x.type === type)) return {ok: false, name, server, records: r.records, error: `${name}: no ${type} record (name server ${server})`};
    return {ok: true, name, server, type, address: r.answer, records: r.records};
  }},
  // `clear ip dhcp binding`: the server forgets its bindings (all, or the one for `ip`); the clients keep using their addresses until they renew
  dhcpClear: {required: ["src"], run: (net, a) => ({ok: true, cleared: dhcpClearBindings(net.node(a.src).l3 || net.node(a.src), a.ip ?? null)})},
  dhcpClearConflict: {required: ["src"], run: (net, a) => ({ok: true, cleared: dhcpClearConflicts(net.node(a.src).l3 || net.node(a.src), a.ip ?? null)})},
  dhcpRelease: {required: ["src"], run: (net, a) => dhcpRelease(net, a.src, {iface: a.iface})},
  dhcpRenew: {required: ["src"], run: (net, a) => dhcpRenew(net, a.src, {iface: a.iface})},
  dhcp: {required: ["src"], run: (net, a) => dhcp(net, a.src, {iface: a.iface, tries: a.tries ?? 3, interval: a.interval ?? 1})},
  ftp: {required: ["src", "dst", "user", "password", "mode", "operation"], run: ftpAction},
  mailSend: {required: ["src", "dst", "from", "to", "subject", "body"], run: mailSend},
  mailReceive: {required: ["src", "dst", "user", "password"], run: mailReceive},
  // A TCP connect scan of a host: {src, dst, ports?: "1-1024", timeout?} -> {open, closed, filtered, results: [{port, state}]} (engine/src/scan.js)
  scan: {required: ["src", "dst"], run: scanAction},
  tcp: {required: ["src", "dst", "port"], run: (net, a) => a.dialog ? dialogAction(net, a) : tcpAction(net, a)},
  // Arm a one-time loss: the `dataSegment`-th TCP segment that carries payload and leaves `cable` ("C:eth0") is lost at the far end
  // of the cable (counted on the cable, never received). ARP, SYNs, ACKs and FINs do not count; a retransmission is a new segment.
  dropOnce: {required: ["cable", "dataSegment"], run: (net, a) => {
    const [n, i] = String(a.cable).split(":"); if (!net.nodes.has(n) || !net.node(n).ifaces[i]) throw new Error(`no such cable end: ${a.cable}`);
    if (!Number.isInteger(a.dataSegment) || a.dataSegment < 1 || a.dataSegment > 999) throw new Error("dataSegment is a whole number from 1 to 999");
    (net.dropOnce ||= []).push({cable: a.cable, n: a.dataSegment, seen: 0, done: false}); return {cable: a.cable, dataSegment: a.dataSegment, armed: true};
  }},
  // Every TCP SYN+ACK that leaves `cable` is lost at the far end from now on, so the connections it answers stay half open.
  dropSynAck: {required: ["cable"], run: (net, a) => {
    const [n, i] = String(a.cable).split(":"); if (!net.nodes.has(n) || !net.node(n).ifaces[i]) throw new Error(`no such cable end: ${a.cable}`);
    (net.dropSynAck ||= new Set()).add(a.cable); return {cable: a.cable, armed: true};
  }},
  // Pause `seconds` of simulated time (MAC entries age; use "keepCaches": true on the actions around it).
  wait: {required: ["seconds"], run: (net, a) => { const until = net.time + a.seconds; net.run(until); if (net.time < until) net.time = until; return {waited: a.seconds, time: net.time}; }},   // the clock advances even when no event is due (RIP timers)
  // The spanning-tree state of a switch right now (root, port roles and states, topology-change flag).
  stp: {required: ["switch"], run: (net, a) => {
    const n = net.nodes.get(a.switch); if (!n || n.kind !== "switch" || !n.stp) throw new Error(`${a.switch} is not a switch running spanning tree`);
    return {switch: a.switch, ...n.stp.describe()};
  }},
  // DHCP snooping bindings, dynamic ARP inspection and IP source guard on a switch right now (engine/src/l2guard.js): {switch, bindings, arpInspection, ipSourceGuard, ...}
  l2guard: {required: ["switch"], run: (net, a) => {
    const n = net.nodes.get(a.switch); if (!n || n.kind !== "switch") throw new Error(`no switch named ${a.switch}`);
    const g = n.l2guardState(); if (!g) throw new Error(`${a.switch} does not run DHCP snooping`);
    return {switch: a.switch, ...g};
  }},
  // The MAC address table of a switch right now: [{vlan, mac, port, age}]
  // DHCP snooping on a switch right now: {switch, trusted: [ports], dropped: {port: count}}
  // IGMP (igmp.js): a PC or server joins or leaves a multicast group, sends datagrams to one, and a switch's snooping table is read
  igmpJoin: {required: ["src", "group"], run: (net, a) => { const [n, i] = multicastHost(net, a); return {joined: n.joinGroup(i, a.group)}; }},
  igmpLeave: {required: ["src", "group"], run: (net, a) => { const [n, i] = multicastHost(net, a); return {left: n.leaveGroup(i, a.group)}; }},
  multicast: {required: ["src", "group", "port"], run: (net, a) => { const [n, i] = multicastHost(net, a); return {sent: n.sendGroup(i, a.group, {port: a.port, count: a.count ?? 1, size: a.size ?? 20})}; }},
  igmpSnooping: {required: ["switch"], run: (net, a) => {
    const n = net.nodes.get(a.switch); if (!n || n.kind !== "switch") throw new Error(`no switch named ${a.switch}`);
    return {switch: a.switch, ...(n.igmp ? n.igmp.describe() : {snooping: false, querier: false, off: [], vlans: []})};
  }},
  dhcpSnooping: {required: ["switch"], run: (net, a) => {
    const n = net.nodes.get(a.switch); if (!n || n.kind !== "switch") throw new Error(`no switch named ${a.switch}`);
    return {switch: a.switch, ...(n.dhcpSnoopingState() || {trusted: [], dropped: {}})};
  }},
  macTable: {required: ["switch"], run: (net, a) => {
    const n = net.nodes.get(a.switch); if (!n || n.kind !== "switch") throw new Error(`no switch named ${a.switch}`);
    return {switch: a.switch, entries: n.macTable()};
  }},
  // Port security on a switch right now: [{port, max, violation, secured, violations, errdisabled}]
  portSecurity: {required: ["switch"], run: (net, a) => {
    const n = net.nodes.get(a.switch); if (!n || n.kind !== "switch") throw new Error(`no switch named ${a.switch}`);
    return {switch: a.switch, ports: n.portSecurity()};
  }},
  // Storm control on a switch right now: [{port, broadcast: {rate, burst, passed, dropped}}]
  stormControl: {required: ["switch"], run: (net, a) => {
    const n = net.nodes.get(a.switch); if (!n || n.kind !== "switch") throw new Error(`no switch named ${a.switch}`);
    return {switch: a.switch, ports: n.stormControl()};
  }},
  // The port-channels of a switch right now: each channel's members with their LACP state bytes and whether they carry traffic.
  lacp: {required: ["switch"], run: (net, a) => {
    const n = net.nodes.get(a.switch); if (!n || n.kind !== "switch") throw new Error(`no switch named ${a.switch}`);
    return {switch: a.switch, channels: [...n.channels.values()].map(c => c.describe())};
  }},
  syslog: {required: ["src", "dst", "message"], run: (net, a) => syslogSend(net, a.src, a.dst, {message: a.message, tag: a.tag, facility: a.facility, severity: a.severity, settle: a.settle})},
  // One NTP client query (UDP 123); returns the server's stratum.
  ntp: {required: ["src", "dst"], run: (net, a) => {
    const before = new Map([...net.nodes.values()].map(n => [n, (n.ntpLog || []).length]));
    const r = ntpQuery(net, a.src, a.dst, {version: a.version, timeout: a.timeout});
    // what each server logged because of this query: "vn=4 mode=3 len=48"
    return {...r, received: [...before].flatMap(([n, i]) => (n.ntpLog || []).slice(i).map(q => `vn=${q.vn} mode=${q.mode} len=${q.size}`))};
  }},
  udp: {required: ["src", "dst", "port"], run: (net, a) => udpRequest(net, a.src, a.dst, a.port, {probe: true})},
  // `count` UDP datagrams of `size` payload bytes, back to back, no answer expected (load for link shaping)
  udpBurst: {required: ["src", "dst", "port", "count", "size"], run: (net, a) => {
    const n = stackOf(net, a.src); const sport = n.nextPort++; let sent = 0;
    for (let k = 0; k < a.count; k++) if (n.sendIp({dst: a.dst, ttl: 64, proto: "udp", udp: {sport, dport: a.port, payload: null, size: a.size}})) sent++;
    return {sent};
  }},
  // Several lots of datagrams back to back, each to its own port and mark, and the order they reached the far end (quality of service).
  udpMix: {required: ["src", "dst", "sends"], run: (net, a) => {
    const n = stackOf(net, a.src), sport = n.nextPort++, received = []; let sent = 0;
    net.taps.add((node, ifname, frame) => {
      const p = frame.ip;
      if (p?.udp?.sport === sport && p.src !== undefined && p.dst === a.dst && node.ifaces[ifname].peer.node.owns?.(a.dst)) received.push([p.udp.dport, p.udp.size, p.dscp ?? 0].join("/"));
    });
    for (const x of a.sends) for (let k = 0; k < x.count; k++) if (n.sendIp({dst: a.dst, ttl: 64, proto: "udp", ...(x.dscp === undefined ? {} : {dscp: x.dscp}), udp: {sport, dport: x.port, payload: null, size: x.size}})) sent++;
    return {sent, received};
  }},
};
// Time and cables, for protocols that need them (RIP): advance the clock; cut or restore a cable (both ends lose
// carrier); read a router's RIP table.
ACTIONS.snmp = {required: ["src", "dst", "community", "oid"], run: snmpAction};
ACTIONS.management = {required: ["src", "dst", "protocol", "stage"], run: managementAction};
ACTIONS.aaa = {required: ["src", "kind"], run: aaaAction};
ACTIONS.phone = {required: ["src", "op"], run: phoneAction};
// the small devices and their protocols (things.js, mqtt.js, modbus.js)
ACTIONS.device = {required: ["src"], run: deviceAction};
ACTIONS.mqttPublish = {required: ["src", "broker", "topic", "message"], run: publishAction};
ACTIONS.mqttSubscribe = {required: ["src", "broker", "topics"], run: subscribeAction};
ACTIONS.modbus = {required: ["src", "dst", "op", "table", "address"], run: modbusAction};
ACTIONS.reload = {required: ["src"], run: (net, a) => net.reload(a.src, a.current ? captureStartup(net.spec, a.src) : undefined, validateSpec)};
ACTIONS.link = {required: ["end", "up"], run: (net, a) => net.setLink(a.end, !!a.up) ? {end: a.end, up: !!a.up} : {end: a.end, up: !!a.up, missing: true}};
// A node's LLDP neighbor table: {t, neighbors: [{iface, chassisId, portId, portDescr, sysName, sysDescr, caps, ttl}]}
ACTIONS.vrrpState = {required: ["src"], run: (net, a) => { const n = net.node(a.src); return {t: net.time, groups: n.vrrp ? n.vrrp.describe() : []}; }};
ACTIONS.hsrpState = {required: ["src"], run: (net, a) => { const n = net.node(a.src); return {t: net.time, groups: n.hsrp ? n.hsrp.describe() : []}; }};
ACTIONS.lldpNeighbors = {required: ["src"], run: (net, a) => { const n = net.node(a.src); return {t: net.time, neighbors: n.lldp ? n.lldp.neighbors() : []}; }};
ACTIONS.ripTable = {required: ["src"], run: (net, a) => { const n = net.node(a.src); return {t: net.time, routes: n.rip ? n.rip.describe() : []}; }};
// One network across every RIP router: {t, routers: {R1: {metric, nextHop, type} | null}}
ACTIONS.ripRoute = {required: ["network"], run: (net, a) => {
  const routers = {};
  for (const n of net.nodes.values()) if (n.rip) { const r = n.rip.describe().find(x => x.network === a.network); routers[n.name] = r ? {metric: r.metric, nextHop: r.nextHop, type: r.type} : null; }
  return {t: net.time, routers};
}};
// A router's BGP neighbors and table: {t, asn, neighbors: [{ip, remoteAs, state, ...}], routes: [{prefix, from, best, valid, nextHop, asPath, origin, localPref, med}]}
ACTIONS.bgpTable = {required: ["src"], run: (net, a) => { const n = net.node(a.src); return {t: net.time, asn: n.bgp ? n.bgp.asn : null, neighbors: n.bgp ? n.bgp.neighbors() : [], routes: n.bgp ? n.bgp.describe() : []}; }};
// A router's EIGRP neighbors and topology table: {t, neighbors, topology: [{prefix, state, fd, paths: [{via, iface, metric, reported, successor, feasible}]}]}
ACTIONS.eigrpTopology = {required: ["src"], run: (net, a) => { const n = net.node(a.src); return {t: net.time, neighbors: n.eigrp ? n.eigrp.neighbors() : [], topology: n.eigrp ? n.eigrp.topology() : []}; }};
export function registerAction(name, def) { ACTIONS[name] = def; }

export function validateActions(actions, spec = null) {
  const errors = [];
  const names = new Set(spec && Array.isArray(spec.nodes) ? spec.nodes.map(n => n && n.name) : []);
  if (!Array.isArray(actions)) return {ok: false, errors: [{path: "$", message: "actions must be a JSON array"}], warnings: []};
  actions.forEach((a, i) => {
    const p = `$[${i}]`;
    if (!isObj(a)) return errors.push({path: p, message: "an action must be an object"});
    const def = ACTIONS[a.do];
    if (!def) return errors.push({path: `${p}.do`, message: `unknown action "${a.do}" (known: ${Object.keys(ACTIONS).join(", ")})`});
    for (const k of def.required) if (a[k] === undefined) errors.push({path: `${p}.${k}`, message: `${a.do} needs "${k}"`});
    if (spec && a.src !== undefined && !names.has(a.src)) errors.push({path: `${p}.src`, message: `no node named "${a.src}"`});
    const sn = spec && Array.isArray(spec.nodes) && spec.nodes.find(n => n && n.name === a.src);
    if (sn && sn.kind === "switch" && !isObj(sn.ifaces) && a.do !== "reload" && a.do !== "aaa") errors.push({path: `${p}.src`, message: `${a.src} is a switch with no IP interfaces: a VLAN interface needs an address first`});
    if (a.do === "management" && (!["ssh", "telnet"].includes(a.protocol) || !["probe", "authenticate"].includes(a.stage) || (!isIp(a.dst) && !(a.protocol === "ssh" && isIp6(a.dst)))))
      errors.push({path: p, message: "management needs an IPv4 destination, protocol ssh or telnet, and stage probe or authenticate"});
    if (a.do === "management" && a.readyAt !== undefined && !(Number.isFinite(a.readyAt) && a.readyAt >= 0))
      errors.push({path: p + ".readyAt", message: "expected a nonnegative simulation time"});
    if (a.do === "management" && a.stage === "authenticate") {
      if (a.username !== undefined && !(typeof a.username === "string" && /^[A-Za-z][\w.-]*$/.test(a.username)))
        errors.push({path: p + ".username", message: "expected a local account name"});
      if (a.protocol === "ssh" && !((sealedText(a.sealed) || (typeof a.digest === "string" && /^[a-f0-9]{64}$/.test(a.digest)) || (typeof a.scrypt === "string" && /^\$9\$[./0-9A-Za-z]{14}\$[./0-9A-Za-z]{43}$/.test(a.scrypt))) && Number.isInteger(a.length) && a.length >= 0 && a.length <= 128))
        errors.push({path: p, message: "SSH authentication needs a credential digest and length"});
      // the saved form; a file from before it holds the typed one
      if (a.protocol === "telnet" && !telnetPassword(a.sealed === undefined ? a.password : sealedText(a.sealed) ? revealed(a.sealed) : null))
        errors.push({path: p, message: "Telnet authentication needs a password of at most 128 printable characters"});
    }
    if (a.do === "aaa" && (!["login", "enable", "stop"].includes(a.kind) || (a.sealed !== undefined && !sealedText(a.sealed))))
      errors.push({path: p, message: "aaa needs kind login, enable or stop"});
    if (a.do === "ping" && a.size !== undefined && !(Number.isInteger(a.size) && a.size >= 0 && a.size <= 65000)) errors.push({path: `${p}.size`, message: "size is a whole number of payload bytes, 0 to 65000"});
    if (a.do === "ping" && a.source !== undefined && !isIp(a.source)) errors.push({path: `${p}.source`, message: "source is an IPv4 address of the sending device"});
    if (a.do === "scan" && a.ports !== undefined && !(typeof a.ports === "string" && parsePorts(a.ports))) errors.push({path: `${p}.ports`, message: "ports is a list like 22,80,1000-1024 (at most 4096 ports)"});
    if (["dns", "nslookup"].includes(a.do) && a.type !== undefined && !QUERY_TYPES.includes(a.type)) errors.push({path: `${p}.type`, message: `type is one of ${QUERY_TYPES.join(", ")}`});
    if (a.do === "wait" && !(typeof a.seconds === "number" && a.seconds >= 0)) errors.push({path: `${p}.seconds`, message: "seconds must be a number ≥ 0"});
    if (a.switch !== undefined && !(spec && Array.isArray(spec.nodes) ? spec.nodes.some(n => n && n.name === a.switch && n.kind === "switch") : typeof a.switch === "string")) errors.push({path: `${p}.switch`, message: `no switch named "${a.switch}"`});
    if (a.keepCaches !== undefined && typeof a.keepCaches !== "boolean") errors.push({path: `${p}.keepCaches`, message: "keepCaches must be true or false"});
    if (a.settle !== undefined && !(typeof a.settle === "number" && a.settle >= 0)) errors.push({path: `${p}.settle`, message: "settle must be seconds ≥ 0"});
    if (a.at !== undefined && !(typeof a.at === "number" && Number.isFinite(a.at) && a.at >= 0)) errors.push({path: `${p}.at`, message: "at is a start time in seconds of network time, ≥ 0"});
  });
  return {ok: !errors.length, errors, warnings: []};
}

export class SpecError extends Error {
  constructor(what, errors) { super(`${what} is not valid:\n` + errors.map(e => `  ${e.path}: ${e.message}`).join("\n")); this.errors = errors; }
}

checkWith(spec => validateSpec(spec).errors.length);   // unplugged.js puts a setting back only if the network still passes

/** Validate, then build. Throws SpecError listing every problem. */
export function loadSpec(spec, opts) {
  const v = validateSpec(spec);
  if (!v.ok) throw new SpecError("spec", v.errors);
  return Network.fromSpec(spec, opts);
}

/**
 * Run actions on a spec. Caches (ARP, MAC tables) are flushed before every action unless it says "keepCaches": true, so each starts cold
 * and its frame counts don't depend on the order. Returns one entry per action:
 * {action, result, frames: {"A:if>B:if": n}, trace?: [{t, node, event, detail}]}.
 */
// Traffic from a device that is not running fails with that reason, not with "no route".
for (const kind of ["ping", "traceroute", "dns", "nslookup", "udp", "tcp"]) {
  const run = ACTIONS[kind].run;
  ACTIONS[kind].run = (net, a) => { const why = notRunning(net, a.src); return why ? {ok: false, error: why} : run(net, a); };
}

export function runActions(spec, actions, {trace = false, delayFirstProbe, raContent = false} = {}) {
  // A run that scripts `dhcp` actions is the DHCP client itself (the validators compare those exchanges with Linux, frame for frame), so no client
  // starts on its own; a run with none starts the interfaces in DHCP mode first and lets them get their leases before the first action.
  const net = loadSpec(spec, {autoDhcp: !(Array.isArray(actions) && actions.some(a => a && a.do === "dhcp"))});
  if (delayFirstProbe) net.delayFirstProbe = delayFirstProbe;   // neigh.js
  const va = validateActions(actions, spec);
  if (!va.ok) throw new SpecError("actions", va.errors);
  if (actions[0]?.at === undefined && net.wireless.stations().some(s => s.ssid)) net.run(0.2);
  if (actions[0]?.at === undefined && spec.nodes.some(n => n.dialers)) net.run(3);   // PPPoE dials half a second after the start
  dhcpWarmup(net);
  const out = [];
  // Port mirroring: the frames that leave each monitor port, in order, as "A:eth0>B:eth0 icmp 8" (validate/span compares them with tcpdump).
  const monPorts = new Set([...net.nodes.values()].flatMap(n => n.mirrorDest ? [...n.mirrorDest].map(p => `${n.name}:${p}`) : []));
  let mirrored = {};
  if (monPorts.size) {
    const macName = new Map([...net.nodes.values()].flatMap(n => Object.values(n.ifaces).filter(i => i.mac).map(i => [i.mac.toLowerCase(), `${n.name}:${i.name}`])));
    const nm = m => macName.get(m.toLowerCase()) ?? m.toLowerCase();
    net.taps.add((node, ifname, f) => {
      if (!monPorts.has(`${node.name}:${ifname}`)) return;
      const what = f.type === "arp" ? `arp ${f.arp.op}` : f.type === "ipv4" ? `${f.ip.proto}${f.ip.icmp ? " " + f.ip.icmp.type : ""}` : f.type;
      const peer = node.ifaces[ifname].peer;
      (mirrored[`${node.name}:${ifname}>${peer.node.name}:${peer.name}`] ||= []).push(`${nm(f.src)}>${nm(f.dst)} ${what}`);
    });
  }
  const withV6 = [...net.nodes.values()].some(n => (n.l3 || n).v6);
  let dhcp6Packets = {}, raFlags = {};
  const withDhcp6 = [...net.nodes.values()].some(n => n.v6?.dhcp);
  let icmp6 = {};   // ICMPv6 message types sent per cable direction during the current action (validate/ipv6 compares them with tcpdump)
  let adverts = {};   // with `raContent`: what every router advertisement says, per cable direction, in the form validate/ipv6 reads from a capture
  if (withV6) net.taps.add((node, ifname, f) => {
    if (f.type !== "ipv6") return;
    const peer = node.ifaces[ifname].peer, key = `${node.name}:${ifname}>${peer.node.name}:${peer.name}`;
    const msg = f.ip6.udp?.payload?.dhcp6;
    if (msg) (dhcp6Packets[key] ||= []).push(DHCP6_TYPE[msg.type]);
    if (f.ip6.proto !== "icmp6") return;
    (icmp6[key] ||= []).push(f.ip6.icmp.type);
    if (raContent && f.ip6.icmp.type === 134) {
      const i = f.ip6.icmp, prefixes = [i.prefix, i.extraPrefix].filter(Boolean);
      (adverts[key] ||= []).push({src: f.ip6.src, dst: f.ip6.dst, hopLimit: f.ip6.hl, curHopLimit: i.curHopLimit, flags: (i.managed ? 0x80 : 0) | (i.other ? 0x40 : 0),
        routerLifetime: i.routerLifetime, reachable: 0, retrans: 0, slla: i.slla?.toLowerCase() ?? null, options: [...(i.slla ? [1] : []), ...prefixes.map(() => 3)],
        prefixes: prefixes.map(x => ({cidr: x.cidr, flags: (x.onLink ? 0x80 : 0) | (x.autonomous ? 0x40 : 0), valid: x.validLifetime, preferred: x.preferredLifetime}))
          .sort((a, b) => a.cidr < b.cidr ? -1 : a.cidr > b.cidr ? 1 : 0)});
    }
    if (withDhcp6 && f.ip6.icmp.type === 134) {
      const {managed, other, prefix} = f.ip6.icmp;
      (raFlags[key] ||= []).push([!!managed, !!other, !!prefix?.autonomous]);
    }
  });
  for (const a of actions) {
    mirrored = {};
    icmp6 = {}; dhcp6Packets = {}; raFlags = {}; adverts = {};
    if (a.at !== undefined && a.at > net.time) net.run(a.at);   // "at": the action starts at that network time (the same meaning as a step's `at` in engine/tools/run_aging.mjs); without it, where the last one ended
    if (!a.keepCaches) net.flushCaches();   // keepCaches: carry ARP caches and MAC tables over from the last action
    const before = net.snapshot(); const t0 = net.trace.length; const qBefore = queueStats(net);
    const result = ACTIONS[a.do].run(net, a);
    net.settle(a.settle ?? (["wait", "macTable", "stp", "lacp"].includes(a.do) ? 0 : 1));
    const entry = {action: a, result, frames: net.diff(before)};
    if (monPorts.size) entry.mirrored = mirrored;
    const q = queueStats(net);
    if (Object.keys(q).length) { entry.drops = {}; for (const [k, v] of Object.entries(q)) { const d = v.dropped - (qBefore[k]?.dropped ?? 0); if (d) entry.drops[k] = d; } }
    if (withV6) entry.icmp6 = icmp6;
    if (raContent) entry.adverts = adverts;
    const autoconf = [...net.nodes.values()].filter(n => n.v6 && n.v6.slaac.length);
    if (autoconf.length) entry.slaac = Object.fromEntries(autoconf.map(n => [n.name, n.v6.learned()]));   // what autoconfiguration built (validate/ipv6 compares it with the kernel)
    const nats = [...net.nodes.values()].filter(n => n.nat);
    const policies = [...net.nodes.values()].filter(n => n.qos);
    if (policies.length) entry.qos = Object.fromEntries(policies.map(n => [n.name, qosReport(net, n.name)]));   // per port and direction: each class's counters since the start
    if (nats.length) entry.nat = Object.fromEntries(nats.map(n => [n.name, n.nat.conntrack()]));   // live tracking entries, in conntrack's shape (validate/nat compares them)
    if (withDhcp6) {
      entry.dhcp6Packets = dhcp6Packets;
      entry.raFlags = raFlags;
      entry.dhcp6 = Object.fromEntries([...net.nodes.values()].filter(n => n.v6?.dhcp).map(n => [n.name, n.v6.dhcp.status()]));
    }
    const acls6 = [...net.nodes.values()].map(n => n.l3 || n).filter(n => n.v6?.acl);
    if (acls6.length) entry.acl6Counters = Object.fromEntries(acls6.map(n => [n.name, n.v6.acl.counters()]));
    const acls = [...net.nodes.values()].filter(n => (n.l3 || n).acl);
    if (acls.length) entry.aclCounters = Object.fromEntries(acls.map(n => [n.name, (n.l3 || n).acl.counters()]));   // cumulative match counts per list and rule (validate/acl compares them with nftables counters)
    const fws = [...net.nodes.values()].filter(n => n.firewall && n.firewall.policy.length);
    if (fws.length) entry.firewallCounters = Object.fromEntries(fws.map(n => [n.name, n.firewall.acl.counters()]));   // cumulative match counts per policy and rule (validate/firewall compares them with nftables counters)
    if (trace) entry.trace = net.trace.slice(t0);
    out.push(entry);
  }
  return out;
}

// Applying a changed spec to a running network (engine/src/live.js); re-exported here so the CLI, which loads only spec.js, can use it.
export {applySpec} from "./live.js";
export {qosReport, queuePlan, policyClasses, DSCP_NAMES, MATCH_PROTOCOLS, CLASS_DEFAULT} from "./qos.js";
