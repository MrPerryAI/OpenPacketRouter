import {textBytes} from "./wireless-frames.js";

const PORT = 5246;
const DISCOVERY_INTERVAL = 3;
const ECHO_INTERVAL = 30;
const ECHO_TIMEOUT = 3;
const MAX_MISSED = 3;

const labels = {
  join: "Join request", joined: "Join response",
  echo: "Echo request", echoed: "Echo response",
};

export function decodeApJoin(wire) {
  if (typeof wire !== "string") return null;
  try {
    const message = JSON.parse(new TextDecoder().decode(Uint8Array.from(wire, c => c.charCodeAt(0))));
    return Object.hasOwn(labels, message?.type) ? message : null;
  } catch { return null; }
}

export const apJoinLabel = type => labels[type];

function send(node, src, dst, message) {
  const wire = String.fromCharCode(...textBytes(JSON.stringify(message)));
  node.sendIp({src, dst, ttl: 64, proto: "udp", udp: {sport: PORT, dport: PORT, size: wire.length, payload: {apJoin: wire}}});
}

export function listenForAps(node) {
  node.udpHandlers.set(PORT, (payload, ip) => {
    const request = decodeApJoin(payload?.apJoin);
    if (ip.udp.sport !== PORT || ip.dst !== node.ifaces.GigabitEthernet0.ip) return;
    if (request?.type !== "join" && request?.type !== "echo") return;
    if (typeof request.name !== "string" || !/^(?:[\da-f]{2}:){5}[\da-f]{2}$/.test(request.mac) || !Number.isSafeInteger(request.sequence)) return;
    send(node, ip.dst, ip.src, {...request, type: request.type === "join" ? "joined" : "echoed", controller: node.name});
  });
}

export function startApJoin(net, radio, changed) {
  const {node, controller, join} = radio;
  const eth = node.ifaces.Ethernet0;
  const current = () => radio.join === join && !radio.off && !node.retired;
  const later = (seconds, fn) => net._forDevice(node, () => net._after(seconds, () => {
    if (current()) fn();
  }, true));

  function request(type) {
    join.pending = {type, name: node.name, mac: eth.mac, sequence: ++radio.joinSequence};
    if (eth.ip && node.linkUp(eth)) send(node, eth.ip, controller, join.pending);
  }

  function discover() {
    if (join.state === "joined") return;
    request("join");
    later(DISCOVERY_INTERVAL, () => {
      if (join.pending?.type === "join") discover();
    });
  }

  function echo() {
    request("echo");
    const pending = join.pending, session = join.session;
    later(ECHO_TIMEOUT, () => {
      if (join.pending !== pending) return;
      join.pending = null;
      if (++join.missed < MAX_MISSED) return;
      join.state = "lost";
      join.session = null;
      join.controller = null;
      join.wlans = {};
      join.radius = undefined;
      changed();
      later(DISCOVERY_INTERVAL, discover);
    });
    later(ECHO_INTERVAL, () => { if (join.session === session) echo(); });
  }

  node.udpHandlers.set(PORT, (payload, ip) => {
    const reply = decodeApJoin(payload?.apJoin), pending = join.pending;
    if (!current() || !pending || !reply || ip.src !== controller || ip.dst !== eth.ip || ip.udp.sport !== PORT) return;
    if (reply.type !== (pending.type === "join" ? "joined" : "echoed") ||
      reply.name !== pending.name || reply.mac !== pending.mac || reply.sequence !== pending.sequence) return;
    if (pending.type === "echo" && reply.controller !== join.controller) return;
    join.pending = null;
    join.missed = 0;
    if (reply.type === "joined") {
      join.state = "joined";
      join.session = {};
      join.controller = reply.controller;
      changed();
      later(ECHO_INTERVAL, echo);
    }
  });
  join.started = true;
  later(0, discover);
}
