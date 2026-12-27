// What a device does with one frame, layer by layer, in plain words (the Studio inspector's "at the sender" / "at the receiver" cards).
//
//   processing(frame, {fromKind, toKind, lost, notes, from, to}) -> {out: [{layer, title, lines}], in: [{layer, title, lines}]}
//
// Pure: it reads a plain copy of the frame (the shape the engine puts on a cable) and the kinds of the two devices, and describes the
// decisions the layers make. It does not look at engine state, so what it says is what the frame itself shows plus how a device of that kind
// treats such a frame. (Teaching model: wording is ours; it follows the published standards for Ethernet, ARP, IPv4, ICMP, UDP, TCP, DHCP,
// DNS and spanning tree, not a trace from real equipment.)

const BCAST = "ff:ff:ff:ff:ff:ff";
const TCP_FLAGS = {S: "SYN", SA: "SYN+ACK", A: "ACK", PA: "PSH+ACK", FA: "FIN+ACK", R: "RST", RA: "RST+ACK"};
const ICMP = {0: "echo reply", 3: "destination unreachable", 8: "echo request", 11: "time exceeded"};
const isMulticast = m => typeof m === "string" && (parseInt(m.slice(0, 2), 16) & 1) === 1 && m.toLowerCase() !== BCAST;
import {spiText, ikeName, onWire} from "./ipsec.js";
import {describeTftp} from "./tftp.js";
import {isTls, tlsSummary} from "./tls.js";
import {describeMqtt, MQTT_PORT} from "./mqtt.js";
import {describeModbus, MODBUS_PORT} from "./modbus.js";
const PASSES = {modem: "A modem passes the frame between its Ethernet port and the provider's line. It reads no addresses.",
  cloud: "The provider's network carries the frame between the customer's line and the provider's router. It reads no IP addresses."};
/** What the PPPoE header of this frame is for. */
const pppoeLine = f => f.type === "pppoed" ? `PPPoE discovery (${f.pppoe.code}): finding the provider's server and starting a session, before any IP packet can be sent.`
  : `PPPoE session ${f.pppoe.session}: 8 bytes of PPPoE and PPP headers go in front of ${f.ip ? "the IP packet, which is why it may be at most 1492 bytes" : /^Echo/.test(f.ppp?.code) ? "an LCP echo, asking whether the other end still answers" : `a ${String(f.ppp?.protocol ?? "PPP").toUpperCase()} message that sets the session up`}.`;
const L = (layer, title, lines) => ({layer, title, lines: lines.filter(Boolean)});

/** The protocol the frame carries, for the layer 4 / 7 lines. */
function inner(f) {
  if ((f.type === "hdlc" || f.type === "ppp" || f.type === "pppoes") && f.ip) return inner({type: f.proto, ip: f.ip, src: "", dst: ""});
  if (f.type !== "ipv4" || !f.ip) return null;
  const p = f.ip;
  if (p.proto === "icmp") return {name: `ICMP ${ICMP[p.icmp.type] || "type " + p.icmp.type}`, l4: "icmp", p};
  if (p.proto === "tcp") return {name: `TCP ${p.tcp.sport} → ${p.tcp.dport} ${TCP_FLAGS[p.tcp.flags] || p.tcp.flags}`, l4: "tcp", p};
  if (p.proto === "udp") {
    const ports = [p.udp.sport, p.udp.dport];
    const app = p.udp.payload?.ike ? "ike" : typeof p.udp.payload?.tftp === "string" ? "tftp" : ports.includes(67) || ports.includes(68) ? "dhcp" : ports.includes(53) ? "dns" : ports.includes(520) ? "rip" : ports.includes(514) ? "syslog" : ports.includes(123) ? "ntp" : ports.includes(161) || ports.includes(162) ? "snmp" : p.udp.payload?.netflow ? "netflow" : p.udp.payload?.traffic ? "traffic" : p.udp.payload?.rtp ? "rtp" : null;
    return {name: `UDP ${p.udp.sport} → ${p.udp.dport}`, l4: "udp", app, p};
  }
  if (p.proto === "gre") return {name: "GRE", l4: "gre", p};
  if (p.proto === "igmp") return {name: "IGMP", l4: "igmp", p};
  if (p.proto === "esp") return {name: "ESP", l4: "esp", p};
  return {name: p.proto, l4: p.proto, p};
}

function appLines(i, side) {
  if (!i) return [];
  const p = i.p;
  if (i.app === "ike") { const m = p.udp.payload.ike;
    return [`${ikeName(onWire(m))}: the two routers ${m.encrypted ? "talk under the protection they have just agreed" : "agree how to protect the traffic between them"}${side === "in" && m.encrypted ? ", and an observer cannot read it" : ""}.`]; }
  if (i.app === "dhcp") { const d = p.udp.payload?.dhcp || p.udp.payload; const kind = String(p.udp.payload?.dhcp || d?.type || "").toUpperCase();
    return [side === "out" ? `DHCP ${kind || "message"}: the client or server builds the message${kind === "DISCOVER" ? " and broadcasts it because the client has no address yet" : ""}.`
      : `DHCP ${kind || "message"}: ${kind === "DISCOVER" || kind === "REQUEST" ? "a server with a pool for this subnet answers" : "the client takes the offer or the lease"}.`]; }
  if (i.app === "dns") return [side === "out" ? "DNS: the resolver asks the name server about a name." : "DNS: the name server looks the name up in its records and answers."];
  if (i.app === "rip") return [side === "out" ? "RIP: the routing process puts its table into a response." : "RIP: the routing process merges the advertised routes into its table."];
  if (i.app === "tftp") return [describeTftp(p.udp.payload.tftp)];
  if (i.app === "rtp") return [side === "out" ? `Voice: the phone puts a piece of sound in an RTP packet, marked DSCP EF so that it can be given priority.` : "Voice: the phone plays the sound, and uses the time each packet took to report delay and jitter."];
  if (i.l4 === "tcp" && p.tcp.data?.sccp) return [`Call control: ${p.tcp.data.sccp.type}, between a phone and its call manager, marked DSCP CS3.`];
  if (i.app === "snmp") { const c = p.udp.payload?.snmp?.community; return [side === "out" ? `SNMP: the message carries the community name ${c ?? ""} as plain text.` : "SNMP: the community name is checked, and a message with a wrong one gets no answer."]; }
  if (i.app === "netflow") return [side === "out" ? "NetFlow: the router sends what it counted about recent conversations." : "NetFlow: the collector adds the records to its totals."];
  if (i.app === "traffic") return [side === "out" ? "A steady test stream leaves." : "Nothing listens for this test stream, so it is counted and thrown away."];
  if (i.app === "syslog") return [side === "out" ? "Syslog: a log message leaves for the collector." : "Syslog: the collector stores the message."];
  if (i.l4 === "tcp" && Array.isArray(p.tcp.data) && p.tcp.data.length) {
    if (p.tcp.sport === MQTT_PORT || p.tcp.dport === MQTT_PORT) return [describeMqtt(p.tcp.data)];
    if (p.tcp.sport === MODBUS_PORT || p.tcp.dport === MODBUS_PORT) return [describeModbus(p.tcp.data, p.tcp.dport === MODBUS_PORT)].filter(Boolean);
  }
  if (i.l4 === "tcp" && typeof p.tcp.data === "string" && /^(GET|POST|HEAD) |^HTTP\//.test(p.tcp.data)) return [`HTTP: ${p.tcp.data.split("\r\n")[0]}`];
  if (i.l4 === "tcp" && isTls(p.tcp.data)) return [`TLS: ${tlsSummary(p.tcp.data)}.`];
  return [];
}

function l4Lines(i, side) {
  if (!i) return [];
  const p = i.p;
  if (i.l4 === "igmp") {   // IGMP rides directly in IP: there is no port number
    const m = p.igmp;
    if (m.type === "query") return [`IGMP ${m.group === "0.0.0.0" ? "general query: which groups is anyone here in?" : `query: is anyone here still in ${m.group}?`}`];
    if (m.type === "leave" && m.group === "0.0.0.0") return ["IGMP request: a switch asks the querier to ask which groups are in use (spanning tree opened a port)."];
    return [m.type === "report" ? `IGMP report: ${p.src} is a member of ${m.group}.` : `IGMP leave: ${p.src} no longer wants ${m.group}.`];
  }
  if (i.l4 === "gre") {
    const inside = p.gre.inner, size = 4 + (p.gre.key !== undefined ? 4 : 0);
    if (!inside || inside.proto === "gre") return [side === "out" ? `GRE keepalive (${size}-byte header): it holds the reply, which the far router only has to route back.` : "GRE keepalive: the far router takes it apart and routes the reply back; its return tells the sender the tunnel works."];
    return [side === "out" ? `A GRE header (${size} bytes) wraps the packet ${inside.src} → ${inside.dst}, TTL ${inside.ttl}, so it can cross the network inside the outer packet.`
      : "The router that owns the outer destination address takes the GRE header off and receives the inner packet on its tunnel interface. A router in between only routes on the outer address and never reads the packet inside."];
  }
  if (i.l4 === "esp") return [side === "out" ? `ESP: the whole packet is encrypted and checked against change. SPI ${spiText(p.esp.spi)} tells the far router which security association to use; the sequence number is ${p.esp.seq}.`
    : "The router that owns the outer destination address finds the security association by its SPI, checks and decrypts the data, and handles the packet inside. A router in between sees only the outer addresses."];
  if (i.l4 === "icmp") return [side === "out" ? `ICMP ${ICMP[p.icmp.type] || "message"} built (no ports: ICMP rides directly on IP).` : `ICMP ${ICMP[p.icmp.type] || "message"} handed to the ICMP code${p.icmp.type === 8 ? ", which answers with an echo reply" : p.icmp.type === 0 ? ", which wakes the waiting ping" : ""}.`];
  if (i.l4 === "tcp") { const t = p.tcp; return [`TCP ${t.sport} → ${t.dport}, flags ${TCP_FLAGS[t.flags] || t.flags}${t.len ? `, ${t.len} data bytes` : ""}.`,
    side === "out" ? "TCP keeps this segment until it is acknowledged, and resends it if no ACK arrives in time." : t.flags === "S" ? "TCP: a listener on that port accepts the connection (or the port is closed and the answer is a RST)." : "TCP: the segment is matched to its connection, the sequence number checked, and an ACK follows when data arrived."]; }
  if (i.l4 === "udp") return [`UDP ${p.udp.sport} → ${p.udp.dport}: no connection and no acknowledgement.`, side === "in" ? "UDP: a service listening on the destination port gets the datagram; with none, the host answers ICMP port unreachable." : ""];
  return [`Protocol ${p.proto}.`];
}

/** Layer-by-layer processing of one frame at its sender (`out`) and at its receiver (`in`). */
export function processing(f, {from = "?", to = "?", fromKind = "host", toKind = "host", lost = false, collided = false, toMac, fromIf = "", toIf = ""} = {}) {
  if (f?.type === "802.11") {
    return {out: [L(1, "Layer 1 · Physical", [`${from} transmits on channel ${f.wifi.channel}.`]),
      L(2, "Layer 2 · Data link", [f.wifi.summary])],
    in: toIf ? [L(1, "Layer 1 · Physical", [`${to} receives the frame on ${toIf}.`])] : []};
  }
  const out = [], inn = [];
  const i = f ? inner(f) : null;
  // a multicast group that is not one of the link-local ones (224.0.0.x): IGMP snooping decides where it goes
  const groupFrame = !!(f?.type === "ipv4" && f.ip && /^01:00:5e:/i.test(f.dst) && !f.ip.dst.startsWith("224.0.0."));
  const snoopText = "A switch floods a group's frame to every port of the VLAN, unless IGMP snooping and a querier are on: then it goes only toward the querier and, for data, to the ports that joined.";
  const eth = f && f.type !== "hdlc" && f.type !== "ppp";
  const kindName = k => ({switch: "switch", router: "router", host: "host", server: "server"})[k] || "device";

  if (PASSES[fromKind]) out.push(L(1, "Layer 1 · Physical", [PASSES[fromKind]]));
  else if (fromKind === "hub") out.push(L(1, "Layer 1 · Physical", ["A hub repeats the signal out of every other port. It reads no addresses and keeps no table, so it cannot choose a port."]));
  else {
  // ---------------- sender
  out.push(L(1, "Layer 1 · Physical", [`${from} turns the frame into a signal on ${fromIf || "its port"}.`, "The link is up, so the signal travels the cable to the far end."]));
  if (!f) { return {out, in: inn}; }
  if (f.type === "bpdu") {
    out.push(L(2, "Layer 2 · Data link", [`Spanning tree builds a BPDU: root ${Array.isArray(f.bpdu.root) ? f.bpdu.root[1] : "?"}, cost ${f.bpdu.cost ?? "?"}${f.bpdu.tcn ? " (a topology change notice)" : ""}.`,
      "Sent to the reserved spanning-tree group address: switches process it, ordinary hosts ignore it."]));
  } else if (f.type === "eapol") {
    out.push(L(2, "Layer 2 · Data link", ["802.1X: the device and the switch port talk directly in EAPOL frames, before the port passes anything else.", "A switch never forwards them; it turns the EAP message into RADIUS for the server."]));
  } else if (f.type === "lacpdu" || f.type === "lldp") {
    out.push(L(2, "Layer 2 · Data link", [f.type === "lldp" ? "LLDP: the device announces its name and port to its direct neighbour." : "LACP: the port-channel sends its state so the other end can bundle the links.", "Link-local group address: a switch never forwards it on."]));
  } else if (f.type === "vtp") {
    out.push(L(2, "Layer 2 · Data link", [f.vtp.code === "request" ? "VTP: the switch asks its neighbour for the VLAN list." : f.vtp.code === "summary" ? "VTP: the switch announces its domain and revision number." : "VTP: the switch sends its VLAN list.",
      "Sent on a trunk to a group address, in VLAN 1. A transparent switch passes on the same frame."]));
  } else if (f.type === "pppoed" || f.type === "pppoes") {
    out.push(L(2, "Layer 2 · Data link", [pppoeLine(f), `Source MAC ${f.src}, destination ${f.dst}${f.dst === BCAST ? " (broadcast)" : ""}.`]));
  } else if (f.type === "arp") {
    const q = f.arp.op === "request";
    const check = q && f.dst !== BCAST;   // a host checking an address it already has
    out.push(L(2, "Layer 2 · Data link", [check ? `ARP request: ${from} checks that ${f.arp.tpa} is still at ${f.dst}, so it asks that address only.` : q ? `ARP request: ${from} does not know the MAC address of ${f.arp.tpa}, so it asks everyone on this LAN (destination ${BCAST}).` : `ARP reply: ${from} tells ${f.arp.tha} that ${f.arp.spa} is at ${f.arp.sha} (sent straight back, not broadcast).`,
      `Source MAC ${f.src}.`, f.vlan !== undefined ? `Tagged for VLAN ${f.vlan} (802.1Q).` : ""]));
  } else if (eth && fromKind === "switch" && f.type !== "arp") {
    // a switch passes frames on: it does not build the IP packet inside, so it has nothing to say about layers 3 to 7
    out.push(L(2, "Layer 2 · Data link", [`The switch sends the frame on unchanged (source ${f.src}, destination ${f.dst}${f.dst === BCAST ? ", broadcast" : isMulticast(f.dst) ? ", multicast" : ""}).`,
      groupFrame ? snoopText : f.dst === BCAST || isMulticast(f.dst) ? "A broadcast or multicast is flooded out every other forwarding port in the VLAN." : "The port was chosen from the MAC table (destination learned there), or the frame is being flooded because the destination is unknown.",
      f.vlan !== undefined ? `Tagged for VLAN ${f.vlan} (802.1Q).` : ""]));
  } else if (eth) {
    out.push(L(2, "Layer 2 · Data link", [`Ethernet header: source ${f.src}, destination ${f.dst}${f.dst === BCAST ? " (broadcast)" : isMulticast(f.dst) ? " (multicast)" : ""}.`,
      f.dst === BCAST ? "" : fromKind === "switch" ? "The switch looked this destination up in its MAC table." : "The destination MAC is the next hop's, found with ARP (the cache already had it, or ARP ran just before).",
      f.vlan !== undefined ? `Tagged for VLAN ${f.vlan} (802.1Q).` : ""]));
  } else out.push(L(2, "Layer 2 · Data link", [`${f.type.toUpperCase()} framing on a point-to-point serial line: no MAC addresses, no ARP.`, f.ppp ? "An LCP echo: this end asks whether the other still answers. After 5 with no reply the line protocol goes down." : ""]));
  if ((f.type === "ipv4" || f.type === "hdlc" && f.ip || f.type === "ppp" && f.ip || f.type === "pppoes" && f.ip) && fromKind !== "switch") {
    const p = f.ip;
    out.push(L(3, "Layer 3 · Network", [`IPv4 ${p.src} → ${p.dst}, TTL ${p.ttl}.`, fromKind === "router" ? "The router chose the outgoing interface by longest-prefix match in its routing table." : fromKind === "switch" ? "" : "The host sends directly if the destination is on its subnet, otherwise to its default gateway."]));
    out.push(L(4, "Layer 4 · Transport", l4Lines(i, "out")));
    const app = appLines(i, "out"); if (app.length) out.push(L(7, "Layer 7 · Application", app));
  } else if (f.ip6) {
    out.push(L(3, "Layer 3 · Network", [`IPv6 ${f.ip6.src} → ${f.ip6.dst}, hop limit ${f.ip6.hl}.`]));
  }

  }
  if (!f) return {out, in: inn};

  // ---------------- receiver
  if (PASSES[toKind]) { inn.push(L(1, "Layer 1 · Physical", [PASSES[toKind]])); return {out, in: inn}; }
  if (toKind === "hub") {
    inn.push(L(1, "Layer 1 · Physical", collided ? ["The frame collided with another one, so only a damaged signal arrives."] : [`${to} receives the signal on ${toIf || "its port"} and passes it on to every other port. It reads nothing in the frame.`]));
    return {out, in: inn};
  }
  if (collided) { inn.push(L(1, "Layer 1 · Physical", [`Another device sent at the same time: the signals mixed, and ${to} gets no usable frame.`])); return {out, in: inn}; }
  inn.push(L(1, "Layer 1 · Physical", lost ? [`The frame was lost on the cable before it reached ${to}.`] : [`${to} receives the signal on ${toIf || "its port"} and rebuilds the frame.`]));
  if (lost) return {out, in: inn};
  if (toKind !== "switch" && toMac && eth && f.dst !== BCAST && !isMulticast(f.dst) && f.dst.toLowerCase() !== toMac.toLowerCase()) {
    inn.push(L(2, "Layer 2 · Data link", [`The destination ${f.dst} is not this card's address (${toMac}), so the card drops the frame. A capture on ${to} would still record it.`]));
    return {out, in: inn};
  }
  if (f.type === "bpdu") {
    inn.push(L(2, "Layer 2 · Data link", [toKind === "switch" ? "The switch recognises the spanning-tree group address and passes the BPDU to its spanning-tree process: it compares the root and cost with what it has and may change a port role." : "A host does not run spanning tree: the frame is ignored."]));
  } else if (f.type === "eapol") {
    inn.push(L(2, "Layer 2 · Data link", [toKind === "switch" ? "The port reads the EAP message: it asks the RADIUS server, and opens or keeps closed accordingly." : "The device's 802.1X client answers, using its user name and a hash made from its password."]));
  } else if (f.type === "lacpdu" || f.type === "lldp") {
    inn.push(L(2, "Layer 2 · Data link", [f.type === "lldp" ? "Link-local multicast: the device records the neighbour (name, port) and does not forward it." : "The port-channel process updates its view of the partner and the port's state."]));
  } else if (f.type === "vtp") {
    inn.push(L(2, "Layer 2 · Data link", [toKind === "switch" ? `What ${to} does depends on its VTP mode: a server or client compares the domain, revision and password with its own, a transparent switch passes the message on, and a switch with no VTP setting drops it.` : "Only switches read VTP: the frame is ignored."]));
  } else if (f.type === "pppoed" || f.type === "pppoes") {
    inn.push(L(2, "Layer 2 · Data link", toKind === "switch" ? [`The switch learns ${f.src} and passes the frame on. It does not read the PPPoE header.`] : [pppoeLine(f)]));
  } else if (f.type === "arp") {
    inn.push(L(2, "Layer 2 · Data link", toKind === "switch" ? [`The switch learns ${f.src} on ${toIf || "this port"}, then ${f.dst === BCAST ? "floods the broadcast out every other port in the VLAN" : "forwards it out the port where the destination MAC was learned"}. It does not read the ARP payload.`]
      : [f.dst === BCAST ? "Broadcast: every NIC on the LAN accepts it." : "Addressed to this NIC: accepted.", f.arp.op === "request" ? (toKind === "switch" ? "" : `ARP: if ${f.arp.tpa} is mine, I answer and remember ${f.arp.spa} → ${f.arp.sha}; if not, I stay silent.`) : `ARP: ${f.arp.spa} → ${f.arp.sha} is stored in the ARP cache, and the packets that were waiting are sent.`]));
  } else if (eth) {
    if (toKind === "switch") inn.push(L(2, "Layer 2 · Data link", [`The switch learns that ${f.src} is reachable through ${toIf || "this port"}.`, groupFrame ? snoopText : f.dst === BCAST ? "Broadcast: flooded out every other port in the VLAN." : "It looks the destination MAC up: a known port gets the frame alone, an unknown one makes the switch flood it.", "A switch decides here, at layer 2: it never looks at the IP header (unless the frame is for its own address)."]));
    else inn.push(L(2, "Layer 2 · Data link", [`The NIC compares the destination MAC ${f.dst} with its own address${f.dst === BCAST ? ": a broadcast is always accepted" : ""}.`, "Accepted frames go up to the next layer; others are dropped here."]));
  } else inn.push(L(2, "Layer 2 · Data link", [f.ppp ? (f.ppp.code === "Echo-Request" ? "The serial interface answers the echo with a reply." : "The reply arrived, so the line protocol stays up.") : "The serial interface strips the framing and hands the IP packet up."]));
  if ((f.type === "ipv4" || f.type === "hdlc" && f.ip || f.type === "ppp" && f.ip || f.type === "pppoes" && f.ip) && toKind !== "switch") {
    const p = f.ip;
    const group = /^224\.0\.0\./.test(p.dst);
    inn.push(L(3, "Layer 3 · Network", group ? [`${p.dst} is a link-local multicast group: it is never routed (TTL ${p.ttl}). A ${toKind} that runs a protocol listening to that group hands it up, any other device ignores it.`]
      : groupFrame ? [`${p.dst} is a multicast group: a ${toKind} takes the packet only if it has joined that group. Routers here do not forward multicast to another network.`]
      : toKind === "router" ? [`The router checks ${p.dst}: if it is one of its own addresses the packet goes up, otherwise it looks the destination up in the routing table, decrements TTL (${p.ttl} → ${p.ttl - 1}) and forwards it; at TTL 1 it answers ICMP time exceeded; with no route, ICMP destination unreachable.`]
      : [`The host checks that ${p.dst} is its own address${p.dst === "255.255.255.255" ? " or the limited broadcast" : ""}: if so, the packet goes up; otherwise a host drops it.`]));
    inn.push(L(4, "Layer 4 · Transport", toKind === "router" && !["ospf", "rip", "gre", "esp", "ike"].includes(i?.app || i?.l4) ? ["A router that only forwards does not open the layer 4 header (unless it is the destination, or applies an ACL or NAT)."] : l4Lines(i, "in")));
    const app = toKind === "router" ? [] : appLines(i, "in"); if (app.length) inn.push(L(7, "Layer 7 · Application", app));
  }
  void kindName;
  return {out, in: inn};
}
