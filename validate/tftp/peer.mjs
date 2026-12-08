// Present one simulated endpoint on a Linux UDP socket. Only the UDP payload crosses
// this adapter. The simulated stack sees the datagram on its own cable as usual.
import {createSocket} from "node:dgram";
import {readFileSync, writeFileSync} from "node:fs";
import {Network} from "../../engine/src/network.js";
import {fileReader, fileSize} from "../../engine/src/files.js";
import {startTftpCopy} from "../../engine/src/tftp.js";

const [role, direction, name, path, fixture] = process.argv.slice(2);
const spec = JSON.parse(readFileSync(fixture));
const client = role === "client";
if (client) delete spec.nodes[1].services;
const net = Network.fromSpec(spec);
const local = net.node(client ? "A" : "S");
const remote = net.node(client ? "S" : "A");
const address = local.ifaces.eth0.ip;
const sockets = new Map();
const started = performance.now();

function loadFile(path) {
  return {hex: readFileSync(path).toString("hex")};
}

function saveFile(path, file) {
  const read = fileReader(file), blocks = [];
  for (let at = 0; at < fileSize(file); at += 512) blocks.push(Buffer.from(read(at), "latin1"));
  writeFileSync(path, Buffer.concat(blocks));
}

function socket(port, ready) {
  if (sockets.has(port)) return sockets.get(port);
  const sock = createSocket("udp4"), pending = [];
  const handle = {sock, pending, bound: false};
  sockets.set(port, handle);
  sock.on("message", (data, peer) => {
    const wire = data.toString("latin1");
    remote.sockets.add(peer.port);
    remote.sendIp({src: peer.address, dst: address, ttl: 64, proto: "udp",
      udp: {sport: peer.port, dport: port, size: data.length, payload: {tftp: wire}}});
    tick();
  });
  sock.bind(port, address, () => {
    handle.bound = true;
    for (const args of pending) sock.send(...args);
    pending.length = 0;
    ready?.();
  });
  return handle;
}

net.taps.add((node, _iface, frame) => {
  const udp = frame.ip?.udp;
  if (node !== local || typeof udp?.payload?.tftp !== "string") return;
  remote.sockets.add(udp.dport);
  const handle = socket(udp.sport);
  const args = [Buffer.from(udp.payload.tftp, "latin1"), udp.dport, frame.ip.dst];
  if (handle.bound) handle.sock.send(...args);
  else handle.pending.push(args);
});

function tick() { net.run(Math.max(net.time, (performance.now() - started) / 1000)); }
const ticker = setInterval(tick, 2);
if (client) {
  startTftpCopy(net, "A", remote.ifaces.eth0.ip, name, {
    file: direction === "put" ? loadFile(path) : undefined,
    finish(result) {
      if (result.ok && direction === "get") saveFile(path, result.file);
      console.log(JSON.stringify({ok: result.ok, code: result.code}));
      if (!result.ok && result.code !== 1) process.exitCode = 1;
      // Let the last datagram leave its socket before closing.
      setTimeout(() => {
        clearInterval(ticker);
        for (const {sock} of sockets.values()) sock.close();
      }, 50);
    },
  });
} else {
  socket(69, () => console.log("ready"));
  process.stdin.on("data", () => {
    if (direction === "put" && Object.hasOwn(local.services.tftp.files, name)) saveFile(path, local.services.tftp.files[name]);
    clearInterval(ticker);
    for (const {sock} of sockets.values()) sock.close();
    process.stdin.pause();
  });
  process.stdin.resume();
}
