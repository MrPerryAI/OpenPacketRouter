// Infrastructure BSS. The medium delivers whole frames after a short simulated delay.
// Ethernet payloads pass through as engine packets; there is no PHY or CCMP data plane.
import {listenForAps, startApJoin} from "./ap-join.js";
import {authenticateRadius} from "./radius.js";
import {BROADCAST_MAC} from "./addr.js";
import {equal, nonce, pmk} from "./wireless-crypto.js";
import {
  advertisement, assocRequest, assocResponse, authBody, BEACON_INTERVAL, bytes, CHANNELS,
  derivePtk, eapIdentity, eapolKey, hex, keyMic, macFrame, probeBody, RADIO, readMic, reasonBody, snap,
} from "./wireless-frames.js";
import {FLOOR_DBM, bandOf, commonStandard, overlaps, rateFor, signalDbm, wallLoss, widthsOf} from "./radio.js";
import {frameBytes} from "./link.js";

export {pmk as derivePmk} from "./wireless-crypto.js";
export {BEACON_INTERVAL, CHANNELS, derivePtk, keyMic, prfSha1} from "./wireless-frames.js";

const AIR_DELAY = 0.001;
const DWELL = 0.01;
const PAIRWISE_ATTEMPTS = 4;
const DEFAULT_RANGE = 40;
const CONTROLLER_CHANNEL = 6;
const bssidFor = (mac, id) => mac.slice(0, -2) + (parseInt(mac.slice(-2), 16) + id).toString(16).padStart(2, "0");
const securityName = security => security === "open" ? "open" : security === "enterprise" ? "WPA2-Enterprise" : "WPA2-PSK";
const sameNetwork = (a, b) => a.ssid === b.ssid && a.channel === b.channel && a.vlan === b.vlan &&
  (a.security === b.security || (a.security?.wpa2psk !== undefined && a.security.wpa2psk === b.security?.wpa2psk));
const sameRadius = (a, b) => a?.address === b?.address && a?.secret === b?.secret;
const matchesProfile = (sta, ap) => ap.wlan.ssid === sta.wifi?.ssid &&
  (ap.wlan.security === "enterprise") === !!sta.wifi?.enterprise;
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
    this.wlcs = new Map();
    this.layout = null;
    this.walls = [];
    this.busy = new Map();   // access point → until when its channel is taken (projects that name a standard)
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
    this.walls = spec.walls || [];
    const previous = this.radios;
    const current = new Map();
    const controllers = new Map();
    for (const config of spec.nodes) {
      const node = this.net.nodes.get(config.name);
      if (config.model === "WLC" && node && !node.retired) {
        if (this.wlcs.get(node.name)?.node !== node) listenForAps(node);
        controllers.set(node.name, {node, wlans: config.wlc?.wlans || {}, radius: config.wlc?.radius});
      }
      const iface = node?.ifaces[RADIO];
      if (node?.retired || node?.unpowered || iface?.media !== "wireless" || (config.model === "AP" && !config.wlan)) continue;
      const radio = previous.get(node) || {node, iface, seq: 0, gen: 0, state: "not configured", seen: new Map(), bsses: new Map(), bridgeTables: new Map(), joinSequence: 0};
      if (config.model === "LAP" && (!radio.join || radio.controller !== config.controller)) {
        radio.join = {state: config.controller ? "discovering" : "not configured", wlans: {}};
      }
      Object.assign(radio, {wlan: config.wlan, wifi: config.wifi, controller: config.controller,
        range: config.range, position: positionOf(spec, config)});
      this.locate(radio);
      if (radio.wlan || radio.join) {
        const ports = Object.values(node.ifaces).filter(port => port.media !== "wireless" && !port.parent && !port.serial);
        radio.wire = radio.join ? node.ifaces.Ethernet0 :
          ports.find(port => port.name === "Ethernet0" && port.link) || ports.find(port => port.link) || node.ifaces.Ethernet0;
      }
      current.set(node, radio);
    }
    for (const radio of previous.values()) {
      if (!current.has(radio.node) && !radio.wlan && !radio.join) this.leave(radio, "disassociated", 8, true);
    }
    this.radios = current;
    this.wlcs = controllers;
    if (this.net.started) this.refresh();
    else for (const radio of current.values()) this.syncBsses(radio);
  }

  suspend(node) {
    const radio = this.radios.get(node);
    if (radio) { radio.off = true; this.refresh(); }
  }

  active(ap) {
    return !!ap && this.radios.get(ap.node) === ap.radio && ap.radio.bsses.get(ap.id) === ap &&
      !ap.radio.iface.adminDown && !ap.radio.off && !ap.node.retired;
  }

  bsses() { return [...this.radios.values()].flatMap(r => [...r.bsses.values()]); }

  syncBsses(radio) {
    const {join} = radio;
    const controller = join?.state === "joined" && this.wlcs.get(join.controller);
    if (controller && controller.node.ifaces.GigabitEthernet0.ip === radio.controller) {
      join.wlans = controller.wlans;
      join.radius = controller.radius;
    }
    const networks = radio.wlan ? [[null, radio.wlan]] :
      Object.entries(join?.wlans || {}).filter(([, wlan]) => wlan.enabled !== false)
        .map(([id, wlan]) => [Number(id), {...wlan, channel: CONTROLLER_CHANNEL}]);
    const previous = radio.bsses;
    const tables = new Map(networks.map(([, wlan]) => [wlan.vlan, radio.bridgeTables.get(wlan.vlan) || new Map()]));
    radio.bridgeTables = tables;
    radio.bsses = new Map(networks.map(([id, wlan]) => {
      let ap = previous.get(id);
      const radius = wlan.security === "enterprise" ? join?.radius : undefined;
      if (!ap || !sameNetwork(ap.wlan, wlan) || !sameRadius(ap.radius, radius)) {
        ap = {radio, id, node: radio.node, seq: 0,
          bssid: id === null ? radio.iface.mac : bssidFor(radio.iface.mac, id)};
      }
      Object.assign(ap, {wlan, radius, table: tables.get(wlan.vlan), wire: radio.wire, range: radio.range, pos: radio.pos});
      return [id, ap];
    }));
    return previous.size !== radio.bsses.size || [...radio.bsses].some(([id, ap]) => previous.get(id) !== ap);
  }

  lightweightAps() {
    const stations = this.stations().filter(sta => sta.state === "associated");
    return [...this.radios.values()].filter(r => r.join && !r.node.retired).map(r => {
      const wlans = [...r.bsses.values()].map(ap => ({id: ap.id, ...this.describeAp(ap),
        clients: stations.filter(sta => sta.bssid === ap.bssid)}));
      return {node: r.node.name, address: r.wire.ip ?? null, controller: r.controller ?? null,
        controllerNode: r.join.controller ?? null, state: r.join.state, wlans,
        clients: wlans.reduce((count, wlan) => count + wlan.clients.length, 0)};
    });
  }

  controllers() {
    const aps = this.lightweightAps();
    return [...this.wlcs.values()].map(({node, wlans}) => {
      const address = node.ifaces.GigabitEthernet0.ip ?? null;
      const managed = aps.filter(ap => ap.controllerNode === node.name || (address && ap.controller === address));
      return {node: node.name, address, aps: managed, wlans: Object.entries(wlans).map(([id, wlan]) => ({
        id: Number(id), ssid: wlan.ssid, security: securityName(wlan.security),
        hidden: !!wlan.hidden, enabled: wlan.enabled !== false, vlan: wlan.vlan ?? null,
        clients: managed.flatMap(ap => ap.wlans.filter(w => w.id === Number(id)).flatMap(w => w.clients)),
      }))};
    });
  }

  inRange(sta, ap) {
    const distance = Math.hypot(sta.pos.x - ap.pos.x, sta.pos.y - ap.pos.y);
    if (distance > Math.min(ap.range ?? DEFAULT_RANGE, sta.range ?? Infinity)) return false;
    if (this.named(sta, ap)) return !!this.radioLink(sta, ap).rate;
    return !this.walls.length || signalDbm(distance, ap.wlan.channel, wallLoss(this.walls, sta.pos, ap.pos)) >= FLOOR_DBM;
  }

  /** Does either end of this pair name a standard? Only then are rates and shared air simulated. */
  named(sta, ap) { return !!(ap.wlan.standard || sta.wifi?.standard); }

  /** The standard, width, signal and rate between a station and an access point; rate null when they cannot talk. */
  radioLink(sta, ap) {
    const {channel} = ap.wlan;
    const signal = signalDbm(Math.hypot(sta.pos.x - ap.pos.x, sta.pos.y - ap.pos.y), channel, wallLoss(this.walls, sta.pos, ap.pos));
    const standard = commonStandard(ap.wlan.standard, sta.wifi?.standard, channel);
    if (!standard) return {standard: null, width: null, signal, rate: null};
    const allowed = widthsOf(standard, channel), width = Math.max(...allowed.filter(w => w <= (ap.wlan.width ?? 20)), 20);
    return {standard, width, signal, rate: rateFor(standard, width, signal)};
  }

  /** The other access points that take turns on the air with this one: their channels overlap and they hear each other. */
  neighbours(ap) {
    return this.bsses().filter(other => other.radio !== ap.radio && this.active(other) &&
      overlaps(ap.wlan.channel, ap.wlan.width ?? 20, other.wlan.channel, other.wlan.width ?? 20) &&
      signalDbm(Math.hypot(ap.pos.x - other.pos.x, ap.pos.y - other.pos.y), ap.wlan.channel, wallLoss(this.walls, ap.pos, other.pos)) >= FLOOR_DBM);
  }

  /** How long until this data frame has crossed the air: a fixed short delay, or for a named standard its time at the rate, after
   *  whatever its own cell and its neighbours are already sending. */
  airDelay(ap, sta, frame) {
    if (!this.named(sta, ap)) return AIR_DELAY;
    const {rate} = this.radioLink(sta, ap), now = this.net.time;
    const cell = [ap, ...this.neighbours(ap)].map(x => x.radio);
    const start = Math.max(now, ...cell.map(r => this.busy.get(r) ?? 0));
    const end = start + frameBytes(frame) * 8 / ((rate ?? 1) * 1e6);
    this.busy.set(ap.radio, end);
    return end - now + AIR_DELAY;
  }

  describeAp(ap) {
    const {ssid, channel, vlan, hidden, standard} = ap.wlan;
    const shared = standard && this.active(ap) ? [...new Set(this.neighbours(ap).map(x => `${x.node.name} (channel ${x.wlan.channel})`))] : [];
    return {...(standard ? {standard, band: `${bandOf(channel)} GHz`, width: ap.wlan.width ?? 20, ...(shared.length ? {sharesAirWith: shared} : {})} : {}), node: ap.node.name, ssid, channel, security: securityName(ap.wlan.security),
      bssid: ap.bssid, hidden: !!hidden, vlan: vlan ?? null, range: ap.range ?? DEFAULT_RANGE,
      state: this.active(ap) ? "up" : "down", wiredPort: ap.wire?.name ?? null};
  }

  aps() { return this.bsses().map(ap => this.describeAp(ap)); }

  stations() {
    return [...this.radios.values()].filter(r => !r.wlan && !r.join).map(sta => {
      const ap = sta.ap || sta.target;
      const info = ap && this.describeAp(ap);
      const link = ap && (this.named(sta, ap) || this.walls.length) ? this.radioLink(sta, ap) : null;
      const named = ap && this.named(sta, ap);
      const heard = sta.state === "not in range" ? null : info;   // the map still shows which access point is meant
      return {...(link ? {signal: link.signal} : {}), ...(named ? {standard: link.standard, band: `${bandOf(ap.wlan.channel)} GHz`, width: link.width, rate: link.rate} : {}), node: sta.node.name, iface: RADIO, mac: sta.iface.mac, state: sta.state, ssid: sta.wifi?.ssid || null,
        ap: info?.node ?? null, channel: heard?.channel ?? null, bssid: heard?.bssid ?? null, security: heard?.security ?? null, range: sta.range ?? null};
    });
  }

  networks(node) {
    const sta = this.radios.get(typeof node === "string" ? this.net.nodes.get(node) : node);
    if (!sta || sta.iface.adminDown || sta.wlan || sta.join) return [];
    return this.bsses().filter(ap => this.active(ap) && !ap.wlan.hidden && this.inRange(sta, ap)).map(ap => this.describeAp(ap));
  }

  refresh() {
    let bssesChanged = false;
    for (const radio of this.radios.values()) {
      if (radio.join && radio.controller && !radio.join.started && !radio.off) {
        startApJoin(this.net, radio, () => this.refresh());
      }
      if (this.syncBsses(radio)) bssesChanged = true;
    }
    const bsses = this.bsses();
    for (const ap of bsses) {
      if (!this.active(ap)) { ap.beacon = null; ap.table?.clear(); continue; }
      if (!ap.beacon) {
        const token = ap.beacon = {};
        const beacon = () => {
          if (ap.beacon !== token || !this.active(ap)) return;
          this.emit(ap, null, "Beacon", advertisement(ap.wlan, this.net.time, true), {channel: ap.wlan.channel, ssid: ap.wlan.hidden ? "" : ap.wlan.ssid});
          this.net._after(BEACON_INTERVAL, beacon, true);
        };
        this.net._forDevice(ap.node, () => this.net._after(0, beacon, true));
      }
    }
    for (const sta of this.radios.values()) {
      if (sta.wlan || sta.join) continue;
      const matches = bsses.filter(ap => matchesProfile(sta, ap));
      const targets = matches.filter(ap => this.active(ap) && this.inRange(sta, ap));
      const previous = sta.target;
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
      if (sta.ap) continue;
      if (sta.state === "scanning") {
        if (!bssesChanged && previous === sta.target) continue;
        sta.gen++;
      }
      if (targets.includes(sta.failedAp) && ["failed (wrong key)", "credentials rejected"].includes(sta.state)) continue;
      if (["not in range", "no common standard"].includes(sta.state) && !targets.length) continue;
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
      reasonBody(reason), {channel: ap.wlan.channel, reason, bssid: ap.bssid});
    if (wasUp && !sta.node.retired) this.carrier(sta, false);
  }

  carrier(sta, up) {
    this.net._forDevice(sta.node, () => sta.node.linkChange(RADIO, up));
  }

  after(sta, delay, fn) {
    const generation = sta.gen;
    this.net._forDevice(sta.node, () => this.net._after(delay, () => {
      if (sta.gen === generation && this.radios.get(sta.node) === sta && !sta.node.retired) fn();
    }));
  }

  scan(sta) {
    sta.state = "scanning";
    sta.seen.clear();
    const scanChannel = index => {
      const channel = CHANNELS[index];
      if (channel === undefined) {
        const ap = [...sta.seen.keys()].find(ap => this.active(ap) && this.inRange(sta, ap));
        if (ap) this.authenticate(sta, ap);
        // near enough, but the two speak no standard in common
        else sta.state = this.bsses().some(x => this.active(x) && matchesProfile(sta, x) && this.named(sta, x) && !this.radioLink(sta, x).standard &&
          Math.hypot(sta.pos.x - x.pos.x, sta.pos.y - x.pos.y) <= Math.min(x.range ?? DEFAULT_RANGE, sta.range ?? Infinity)) ? "no common standard" : "not in range";
        return;
      }
      this.emit(sta, null, "Probe Request", probeBody(sta.wifi.ssid, channel), {channel, ssid: sta.wifi.ssid});
      for (const ap of this.bsses()) {
        if (!this.active(ap) || ap.wlan.channel !== channel || !matchesProfile(sta, ap) || !this.inRange(sta, ap)) continue;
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
    const details = {channel: ap.wlan.channel, bssid: ap.bssid};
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
            else if (ap.wlan.security === "enterprise") this.enterprise(sta, ap, details, exchange);
            else this.handshake(sta, ap, details, exchange);
          });
        });
      });
    });
  }

  enterprise(sta, ap, details, exchange) {
    sta.state = "checking credentials";
    const credentials = sta.wifi.enterprise;
    const id = sta.seq & 255, generation = sta.gen;
    const send = (code, label, next) => {
      const fromStation = code === 2;
      exchange(fromStation ? sta : ap, fromStation ? ap : sta, "EAP",
        bytes(snap(0x888e), eapIdentity(code, id, fromStation ? credentials.username : "")),
        {...details, ds: fromStation ? 1 : 2, eap: label}, next);
    };
    send(1, "Request Identity", () => send(2, "Response Identity", () => {
      const wlc = this.wlcs.get(ap.radio.join.controller)?.node;
      const done = result => {
        if (sta.gen !== generation || sta.node.retired || !this.active(ap)) return;
        const accepted = result === "accepted";
        send(accepted ? 3 : 4, accepted ? "Success" : "Failure", () => {
          if (accepted) {
            // The EAP method is abstracted. It supplies a fresh PMK to both peers.
            this.handshake(sta, ap, details, exchange, nonce(32));
          } else {
            sta.failedAp = ap;
            this.leave(sta, result, 23);
          }
        });
      };
      if (!ap.radius || !wlc) done("radius unavailable");
      else authenticateRadius(wlc, ap.radius, credentials, done);
    }));
  }

  handshake(sta, ap, details, exchange, enterpriseKey) {
    sta.state = "handshake";
    const authenticatorPmk = enterpriseKey ?? (ap.pmk ||= pmk(ap.wlan.security.wpa2psk, ap.wlan.ssid));
    ap.gtk ||= nonce(16);
    const anonce = nonce(32), snonce = nonce(32);
    const stationPmk = enterpriseKey ?? pmk(sta.wifi.psk || "", sta.wifi.ssid);
    const ptk = (key, a, s) => derivePtk(key, ap.bssid, sta.iface.mac, a, s);
    const verifies = (key, frame, replay) => new DataView(frame.buffer).getBigUint64(9) === replay &&
      equal(keyMic(key.subarray(0, 16), frame), readMic(frame));
    const sendKey = (message, replay, key, next) => {
      const fromAp = message % 2 === 1;
      const body = eapolKey(message, replay, [anonce, snonce, anonce, null][message - 1], key, ap.gtk, ap.wlan.security);
      exchange(fromAp ? ap : sta, fromAp ? sta : ap, "EAPOL-Key", bytes(snap(0x888e), body),
        {...details, ds: fromAp ? 2 : 1, message, replay: Number(replay)}, () => next(body));
    };
    const nextReplay = () => ap.replay = (ap.replay ?? 0n) + 1n;
    const attempt = number => {
      const replay = nextReplay();
      sendKey(1, replay, null, msg1 => {
        const supplicant = ptk(stationPmk, msg1.subarray(17, 49), snonce);
        sendKey(2, replay, supplicant, msg2 => {
          const authenticator = ptk(authenticatorPmk, anonce, msg2.subarray(17, 49));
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
    const sent = this.emit(sta, ap, "Data", snap(etherTypes[frame.type]), {channel: ap.wlan.channel, ds: 1, payload: frame});
    this.after(sta, this.airDelay(ap, sta, frame), () => { if (this.up(node)) { this.net._arrival(sent, ap.node.name, RADIO); this.bridge(ap, sta, frame); } });
  }

  wired(node, port, frame) {
    const radio = this.radios.get(node);
    if ((!radio?.wlan && !radio?.join) || port !== radio.wire?.name) return false;
    if (!radio.join || frame.dst !== radio.wire.mac) {
      const ap = [...radio.bsses.values()].find(ap => this.active(ap) && frame.vlan === ap.wlan.vlan);
      if (ap && etherTypes[frame.type]) {
        const payload = {...frame}; delete payload.vlan;
        this.bridge(ap, ap.wire, payload);
      }
    }
    // A lightweight AP also receives management traffic on this port.
    return !radio.join;
  }

  bridge(ap, ingress, frame) {
    const table = ap.table;
    if (!multicast(frame.src)) table.set(frame.src, {port: ingress, until: this.net.time + 300});
    const entry = table.get(frame.dst);
    if (entry && entry.until <= this.net.time) table.delete(frame.dst);
    const clients = [...this.radios.values()].filter(sta => sta.ap?.table === table && this.up(sta.node));
    const known = clients.find(sta => sta.iface.mac === frame.dst) || table.get(frame.dst)?.port;
    if (ap.wire && ingress !== ap.wire && (!known || known === ap.wire)) {
      ap.node.send(ap.wire.name, ap.wlan.vlan === undefined ? frame : {...frame, vlan: ap.wlan.vlan});
    }
    for (const bss of ap.radio.bsses.values()) {
      if (bss.table !== table) continue;
      const recipients = clients.filter(sta => sta.ap === bss && sta !== ingress && (!known || known === sta));
      if (!recipients.length) continue;
      const sent = this.emit(bss, known === recipients[0] ? known : null, "Data",
        snap(etherTypes[frame.type]), {channel: bss.wlan.channel, ds: 2, payload: frame});
      for (const sta of recipients) this.after(sta, this.airDelay(bss, sta, frame), () => {
        if (this.up(sta.node)) { this.net._arrival(sent, sta.node.name, RADIO); sta.node.receive(RADIO, frame); }
      });
    }
  }

  emit(from, to, subtype, body, details) {
    const {ds = 0, payload, ...decoded} = details;
    const addr2 = from.bssid || from.iface.mac;
    const addr1 = ds === 2 && payload ? payload.dst : to?.bssid || to?.iface.mac || BROADCAST_MAC;
    const addr3 = payload ? (ds === 1 ? payload.dst : payload.src)
      : decoded.bssid || (subtype === "Probe Request" ? BROADCAST_MAC : ds === 1 ? addr1 : addr2);
    const seq = from.seq++ % 4096;
    const summary = decoded.message ? `EAPOL-Key ${decoded.message}/4`
      : decoded.eap ? `EAP ${decoded.eap}` : decoded.reason ? `${subtype} (reason ${decoded.reason})` : subtype;
    const wire = macFrame({subtype, addr1, addr2, addr3, seq, body, ds});
    const frame = {type: "802.11", src: addr2, dst: addr1, wifi: {type: (wire[0] >>> 2) & 3, subtypeCode: wire[0] >>> 4, subtype, summary, addr1, addr2, addr3, seq,
      ...decoded, bytes: hex(wire)}, ...(payload ? {payload} : {})};
    const destination = to ? `${to.node.name}:${RADIO}` : `channel ${decoded.channel}`;
    const key = `${from.node.name}:${RADIO}>${destination}`;
    this.net.counters.set(key, (this.net.counters.get(key) || 0) + 1);
    this.net.log(from.node.name, "802.11", summary);
    for (const tap of this.net.taps) tap(from.node, RADIO, frame, {peer: to?.radio?.iface ?? to?.iface, delay: AIR_DELAY});
    return frame;
  }
}
