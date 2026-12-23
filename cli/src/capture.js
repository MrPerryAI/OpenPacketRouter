// `opr-cli --pcap FILE`: every frame the session puts on a cable, copied as it is sent (a plain copy, like the one Studio records), then
// written as a pcap file.
import {pcap, ipsec} from "./engine-modules.js";

const copy = f => { try { return JSON.parse(JSON.stringify(f, (k, v) => ipsec.wireReplacer(k, typeof v === "bigint" ? String(v) : v))); } catch { return null; } };   // nothing from inside encrypted packets

/** `at`: "DEVICE:PORT" keeps only what crosses the cable on that port; without it every cable is recorded (a frame once per cable). */
export function captureSession(backend, at = null) {
  const frames = [], seen = new WeakSet();
  const attach = () => {
    const net = backend.network();
    if (!net || seen.has(net)) return;
    seen.add(net);
    (net.taps ||= new Set()).add((node, ifname, f) => {
      const peer = node.ifaces[ifname]?.peer;
      if (at && ![`${node.name}:${ifname}`, `${peer?.node.name}:${peer?.name}`].includes(at)) return;
      if (frames.length < 200000) frames.push({t: net.time, frame: copy(f)});
    });
  };
  attach();
  return {attach, file: () => pcap.pcapFile(frames),
    leftOut: made => pcap.leftOut(made, "To capture a serial line, run again with --pcap-at DEVICE:PORT, naming a serial port.")};
}
