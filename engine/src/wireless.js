// Infrastructure BSS. The medium delivers whole frames after a short simulated delay.
// Ethernet payloads pass through as engine packets; there is no PHY or CCMP data plane.
import {BROADCAST_MAC} from "./addr.js";
import {equal, nonce, pmk} from "./wireless-crypto.js";
import {
  advertisement, assocRequest, assocResponse, authBody, BEACON_INTERVAL, bytes, CHANNELS,
  derivePtk, eapolKey, hex, keyMic, macFrame, probeBody, RADIO, readMic, reasonBody, snap,
} from "./wireless-frames.js";

export {pmk as derivePmk} from "./wireless-crypto.js";
export {BEACON_INTERVAL, CHANNELS, derivePtk, keyMic, prfSha1} from "./wireless-frames.js";

const AIR_DELAY = 0.001;
const DWELL = 0.01;
const PAIRWISE_ATTEMPTS = 4;
const DEFAULT_RANGE = 40;
const multicast = mac => (parseInt(mac, 16) & 1) !== 0;
const etherTypes = {arp: 0x0806, ipv4: 0x0800, ipv6: 0x86dd};

export function positionOf(spec, node) {
  const point = Object.hasOwn(spec.layout || {}, node.name) ? spec.layout[node.name] : node;
  if (Number.isFinite(point?.x) && Number.isFinite(point?.y)) return {x: point.x, y: point.y};
  return node.pos ? {x: node.pos[0], y: node.pos[1]} : null;
}

export class Wireless {
  constructor(net) {
    this.net = net;
    this.radios = new Map();
    this.layout = null;
  }

  setLayout(layout) {
    this.layout = layout;
    for (const radio of this.radios.values()) this.locate(radio);
    if (this.net.started) this.refresh();
  }

  locate(radio) {
    const point = this.layout && Object.hasOwn(this.layout, radio.node.name) ? this.layout[radio.node.name] : radio.position;
    radio.pos = point || {x: 0, y: 0};
  }

  sync(spec) {
    const previous = this.radios;
    const current = new Map();
    for (const config of spec.nodes) {
      const node = this.net.nodes.get(config.name);
      const iface = node?.ifaces[RADIO];
      if (node?.retired || iface?.media !== "wireless" || (config.model === "AP" && !config.wlan)) continue;
      const radio = previous.get(node) || {node, iface, seq: 0, gen: 0, state: "not configured", seen: new Map()};
      Object.assign(radio, {wlan: config.wlan, wifi: config.wifi, range: config.range, position: positionOf(spec, config)});
      this.locate(radio);
      if (radio.wlan) {
        const ports = Object.values(node.ifaces).filter(port => port.media !== "wireless" && !port.parent && !port.serial);
        radio.wire = ports.find(port => port.name === "Ethernet0" && port.link) || ports.find(port => port.link) || node.ifaces.Ethernet0;
        radio.table ||= new Map();
      }
      current.set(node, radio);
    }
    for (const radio of previous.values()) {
      if (!current.has(radio.node) && !radio.wlan) this.leave(radio, "disassociated", 8, true);
    }
    this.radios = current;
    if (this.net.started) this.refresh();
  }

  suspend(node) {
    const radio = this.radios.get(node);
    if (radio) { radio.off = true; this.refresh(); }
  }

  active(ap) {
    return !!ap?.wlan && this.radios.get(ap.node) === ap && !ap.iface.adminDown && !ap.off && !ap.node.retired;
  }

  inRange(sta, ap) {
    return Math.hypot(sta.pos.x - ap.pos.x, sta.pos.y - ap.pos.y) <= Math.min(ap.range ?? DEFAULT_RANGE, sta.range ?? Infinity);
  }

  describeAp(ap) {
    const {ssid, channel, vlan, hidden} = ap.wlan;
    return {node: ap.node.name, ssid, channel, security: ap.wlan.security === "open" ? "open" : "WPA2-PSK",
      bssid: ap.iface.mac, hidden: !!hidden, vlan: vlan ?? null, range: ap.range ?? DEFAULT_RANGE,
      state: this.active(ap) ? "up" : "down", wiredPort: ap.wire?.name ?? null};
  }

  aps() { return [...this.radios.values()].filter(r => r.wlan).map(r => this.describeAp(r)); }

  stations() {
    return [...this.radios.values()].filter(r => !r.wlan).map(sta => {
      const ap = sta.ap || sta.target;
      const info = ap && this.describeAp(ap);
      return {node: sta.node.name, iface: RADIO, mac: sta.iface.mac, state: sta.state, ssid: sta.wifi?.ssid || null,
        ap: info?.node ?? null, channel: info?.channel ?? null, bssid: info?.bssid ?? null, security: info?.security ?? null, range: sta.range ?? null};
    });
  }

  networks(node) {
    const sta = this.radios.get(typeof node === "string" ? this.net.nodes.get(node) : node);
    if (!sta || sta.iface.adminDown || sta.wlan) return [];
    return [...this.radios.values()].filter(ap => this.active(ap) && !ap.wlan.hidden && this.inRange(sta, ap)).map(ap => this.describeAp(ap));
  }

  refresh() {
    for (const ap of this.radios.values()) {
      if (!this.active(ap)) { ap.beacon = null; ap.table?.clear(); continue; }
      if (!ap.beacon) {
        const token = ap.beacon = {};
        const beacon = () => {
          if (ap.beacon !== token || !this.active(ap)) return;
          this.emit(ap, null, "Beacon", advertisement(ap.wlan, this.net.time, true), {channel: ap.wlan.channel, ssid: ap.wlan.hidden ? "" : ap.wlan.ssid});
          this.net._after(BEACON_INTERVAL, beacon, true);
        };
        this.net._after(0, beacon, true);
      }
    }
    for (const sta of this.radios.values()) {
      if (sta.wlan) continue;
      const matches = [...this.radios.values()].filter(ap => ap.wlan && ap.wlan.ssid === sta.wifi?.ssid);
      const targets = matches.filter(ap => this.active(ap) && this.inRange(sta, ap));
      sta.target = targets[0] || matches[0] || null;
      if (sta.ap && (sta.off || sta.iface.adminDown || !targets.includes(sta.ap))) {
        const far = this.active(sta.ap) && !this.inRange(sta, sta.ap);
        this.leave(sta, "disassociated", far ? 4 : sta.iface.adminDown ? 8 : 3, sta.iface.adminDown);
      }
      if (sta.off || sta.iface.adminDown || !sta.wifi?.ssid) {
        const state = sta.off || sta.iface.adminDown ? "radio off" : "not configured";
        if (sta.state !== state) { sta.gen++; sta.state = state; }
        continue;
      }
      if (sta.ap || sta.state === "scanning") continue;
      if (sta.state === "failed (wrong key)" && targets.includes(sta.failedAp)) continue;
      if (sta.state === "not in range" && !targets.length) continue;
      this.scan(sta);
    }
  }

  leave(sta, state, reason, fromStation = false) {
    const ap = sta.ap;
    const wasUp = sta.state === "associated";
    sta.gen++;
    sta.ap = null;
    sta.aid = null;
    sta.ptk = null;
    sta.state = state;
    if (!ap) return;
    for (const [mac, entry] of ap.table) if (entry.port === sta) ap.table.delete(mac);
    this.emit(fromStation ? sta : ap, fromStation ? ap : sta, reason === 4 || reason === 8 ? "Disassociation" : "Deauthentication",
      reasonBody(reason), {channel: ap.wlan.channel, reason, bssid: ap.iface.mac});
    if (wasUp && !sta.node.retired) this.carrier(sta, false);
  }

  carrier(sta, up) {
    this.net._forDevice(sta.node, () => sta.node.linkChange(RADIO, up));
  }

  after(sta, delay, fn) {
    const generation = sta.gen;
    this.net._after(delay, () => {
      if (sta.gen === generation && this.radios.get(sta.node) === sta && !sta.node.retired) fn();
    });
  }

  scan(sta) {
    sta.state = "scanning";
    sta.seen.clear();
    const scanChannel = index => {
      const channel = CHANNELS[index];
      if (channel === undefined) {
        const ap = [...sta.seen.keys()].find(ap => this.active(ap) && this.inRange(sta, ap));
        if (ap) this.authenticate(sta, ap);
        else sta.state = "not in range";
        return;
      }
      this.emit(sta, null, "Probe Request", probeBody(sta.wifi.ssid, channel), {channel, ssid: sta.wifi.ssid});
      for (const ap of this.radios.values()) {
        if (!this.active(ap) || ap.wlan.channel !== channel || ap.wlan.ssid !== sta.wifi.ssid || !this.inRange(sta, ap)) continue;
        this.after(sta, AIR_DELAY, () => {
          if (!this.active(ap) || !this.inRange(sta, ap)) return;
          this.emit(ap, sta, "Probe Response", advertisement(ap.wlan, this.net.time, false), {channel, ssid: ap.wlan.ssid});
          this.after(sta, AIR_DELAY, () => sta.seen.set(ap, channel));
        });
      }
      this.after(sta, DWELL, () => scanChannel(index + 1));
    };
    this.after(sta, 0, () => scanChannel(0));
  }

  authenticate(sta, ap) {
    sta.ap = ap;
    sta.state = "authenticating";
    const details = {channel: ap.wlan.channel, bssid: ap.iface.mac};
    const exchange = (from, to, subtype, body, fields, next) => {
      this.emit(from, to, subtype, body, {...details, ...fields});
      this.after(sta, AIR_DELAY, next);
    };
    exchange(sta, ap, "Authentication", authBody(1), {transaction: 1, status: 0}, () => {
      exchange(ap, sta, "Authentication", authBody(2), {transaction: 2, status: 0}, () => {
        sta.state = "associating";
        exchange(sta, ap, "Association Request", assocRequest(ap.wlan), {ssid: ap.wlan.ssid}, () => {
          const used = new Set([...this.radios.values()].filter(other => other !== sta && other.ap === ap).map(other => other.aid));
          let aid = 1;
          while (used.has(aid)) aid++;
          const status = aid > 2007 ? 17 : 0; // AP unable to handle another associated station
          sta.aid = status ? null : aid;
          exchange(ap, sta, "Association Response", assocResponse(ap.wlan, aid, status), {status, aid: sta.aid}, () => {
            if (status) { sta.ap = null; sta.state = "association refused"; }
            else if (ap.wlan.security === "open") this.associated(sta);
            else this.handshake(sta, ap, details, exchange);
          });
        });
      });
    });
  }

  handshake(sta, ap, details, exchange) {
    sta.state = "handshake";
    ap.pmk ||= pmk(ap.wlan.security.wpa2psk, ap.wlan.ssid);
    ap.gtk ||= nonce(16);
    const anonce = nonce(32), snonce = nonce(32);
    const stationPmk = pmk(sta.wifi.psk || "", sta.wifi.ssid);
    const ptk = (key, a, s) => derivePtk(key, ap.iface.mac, sta.iface.mac, a, s);
    const verifies = (key, frame, replay) => new DataView(frame.buffer).getBigUint64(9) === replay &&
      equal(keyMic(key.subarray(0, 16), frame), readMic(frame));
    const sendKey = (message, replay, key, next) => {
      const fromAp = message % 2 === 1;
      const body = eapolKey(message, replay, [anonce, snonce, anonce, null][message - 1], key, ap.gtk);
      exchange(fromAp ? ap : sta, fromAp ? sta : ap, "EAPOL-Key", bytes(snap(0x888e), body),
        {...details, ds: fromAp ? 2 : 1, message, replay: Number(replay)}, () => next(body));
    };
    const nextReplay = () => ap.replay = (ap.replay ?? 0n) + 1n;
    const attempt = number => {
      const replay = nextReplay();
      sendKey(1, replay, null, msg1 => {
        const supplicant = ptk(stationPmk, msg1.subarray(17, 49), snonce);
        sendKey(2, replay, supplicant, msg2 => {
          const authenticator = ptk(ap.pmk, anonce, msg2.subarray(17, 49));
          if (!verifies(authenticator, msg2, replay)) return;
          const install = nextReplay();
          sendKey(3, install, authenticator, msg3 => {
            if (!verifies(supplicant, msg3, install)) return;
            sendKey(4, install, supplicant, msg4 => {
              if (!verifies(authenticator, msg4, install)) return;
              sta.ptk = supplicant;
              this.associated(sta);
            });
          });
        });
      });
      // The AP ignores an invalid MIC and waits for a valid response before retrying.
      this.after(sta, number === 1 ? 0.1 : 1, () => {
        if (sta.state !== "handshake") return;
        if (number < PAIRWISE_ATTEMPTS) attempt(number + 1);
        else { sta.failedAp = ap; this.leave(sta, "failed (wrong key)", 15); }
      });
    };
    attempt(1);
  }

  associated(sta) {
    sta.state = "associated";
    sta.gen++; // cancel the handshake timer
    this.carrier(sta, true);
  }

  up(node) {
    const sta = this.radios.get(node);
    return sta?.state === "associated" && !sta.iface.adminDown && this.active(sta.ap) && this.inRange(sta, sta.ap) &&
      (sta.ap.wlan.security === "open" || !!sta.ptk);
  }

  send(node, frame) {
    if (!this.up(node) || !etherTypes[frame.type] || frame.vlan !== undefined) return;
    const sta = this.radios.get(node), ap = sta.ap;
    this.emit(sta, ap, "Data", snap(etherTypes[frame.type]), {channel: ap.wlan.channel, ds: 1, payload: frame});
    this.after(sta, AIR_DELAY, () => { if (this.up(node)) this.bridge(ap, sta, frame); });
  }

  wired(node, port, frame) {
    const ap = this.radios.get(node);
    if (!ap?.wlan || port !== ap.wire?.name) return false;
    if (this.active(ap) && etherTypes[frame.type] && frame.vlan === ap.wlan.vlan) {
      const payload = {...frame}; delete payload.vlan;
      this.bridge(ap, ap.wire, payload);
    }
    return true;
  }

  bridge(ap, ingress, frame) {
    const table = ap.table;
    if (!multicast(frame.src)) table.set(frame.src, {port: ingress, until: this.net.time + 300});
    const entry = table.get(frame.dst);
    if (entry && entry.until <= this.net.time) table.delete(frame.dst);
    const clients = [...this.radios.values()].filter(sta => sta.ap === ap && this.up(sta.node));
    const known = table.get(frame.dst)?.port || clients.find(sta => sta.iface.mac === frame.dst);
    if (ap.wire && ingress !== ap.wire && (!known || known === ap.wire)) {
      ap.node.send(ap.wire.name, ap.wlan.vlan === undefined ? frame : {...frame, vlan: ap.wlan.vlan});
    }
    const recipients = clients.filter(sta => sta !== ingress && (!known || known === sta));
    if (!recipients.length) return;
    this.emit(ap, multicast(frame.dst) ? null : known === recipients[0] ? known : null, "Data",
      snap(etherTypes[frame.type]), {channel: ap.wlan.channel, ds: 2, payload: frame});
    for (const sta of recipients) this.after(sta, AIR_DELAY, () => {
      if (this.up(sta.node)) this.net._forDevice(sta.node, () => sta.node.receive(RADIO, frame));
    });
  }

  emit(from, to, subtype, body, details) {
    const {ds = 0, payload, ...decoded} = details;
    const addr2 = from.iface.mac;
    const addr1 = ds === 2 && payload ? payload.dst : to?.iface.mac || BROADCAST_MAC;
    const addr3 = payload ? (ds === 1 ? payload.dst : payload.src)
      : decoded.bssid || (subtype === "Probe Request" ? BROADCAST_MAC : ds === 1 ? addr1 : addr2);
    const seq = from.seq++ % 4096;
    const summary = decoded.message ? `EAPOL-Key ${decoded.message}/4`
      : decoded.reason ? `${subtype} (reason ${decoded.reason})` : subtype;
    const wire = macFrame({subtype, addr1, addr2, addr3, seq, body, ds});
    const frame = {type: "802.11", src: addr2, dst: addr1, wifi: {type: (wire[0] >>> 2) & 3, subtypeCode: wire[0] >>> 4, subtype, summary, addr1, addr2, addr3, seq,
      ...decoded, bytes: hex(wire)}, ...(payload ? {payload} : {})};
    const destination = to ? `${to.node.name}:${RADIO}` : `channel ${decoded.channel}`;
    const key = `${from.node.name}:${RADIO}>${destination}`;
    this.net.counters.set(key, (this.net.counters.get(key) || 0) + 1);
    this.net.log(from.node.name, "802.11", summary);
    for (const tap of this.net.taps) tap(from.node, RADIO, frame, {peer: to?.iface, delay: AIR_DELAY});
  }
}
