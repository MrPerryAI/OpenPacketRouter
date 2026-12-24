// Seeded random switched networks (2 to 4 switches, parallel trunks, access links between switches, port-channels, native
// VLANs) for mixed-stp.test.js. For a longer comparison run it directly:
//   node engine/test/mixed-stp-nets.js 400 mixed      (mix: plain, pervlan or mixed)
import {pathToFileURL} from "node:url";
import {Network, ping} from "../src/index.js";

export const VLANS = [1, 10, 20];

export function make(n, mix) {
  let seed = n * 7919 + 13;
  const rnd = m => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % m; };
  const pick = a => a[rnd(a.length)];
  rnd(2); rnd(2); rnd(2); rnd(2); rnd(2);
  const count = 2 + rnd(3), switches = [], hosts = [], links = [], trunks = [];
  const single = ["stp", "rstp"], perVlan = ["pvst", "rapid-pvst"];
  for (let i = 1; i <= count; i++) {
    const mode = pick(mix === "plain" ? single : mix === "pervlan" ? perVlan : i === 1 ? perVlan : i === 2 ? single : [...single, ...perVlan]);
    switches.push({name: "S" + i, kind: "switch", stp: {mode, mac: "02:00:00:00:01:0" + i, ...(rnd(2) ? {priority: 4096 * (1 + rnd(8))} : {})}, vlans: {}, channels: {}});
    for (const v of VLANS) {
      switches[i - 1].vlans["h" + v] = {access: v};
      hosts.push({name: `H${i}_${v}`, kind: "host", ifaces: {eth0: `10.0.${v}.${i}/24`}}); links.push([`H${i}_${v}:eth0`, `S${i}:h${v}`]);
    }
  }
  const total = count + rnd(3), oneNative = rnd(3) ? pick([1, 1, 10, 99]) : null;   // two networks in three use one native VLAN on every trunk
  for (let k = 0; k < total; k++) {
    let a, b;
    if (k < count - 1) { a = k; b = k + 1; } else if (rnd(2) && trunks.length) ({a, b} = pick(trunks)); else { a = rnd(count); b = (a + 1 + rnd(count - 1)) % count; }
    const list = VLANS.filter(() => rnd(4) > 0), native = oneNative ?? pick([1, 1, 1, 10, 99]);
    const cfg = rnd(8) === 0 ? {access: pick(VLANS)} : {mode: "trunk", trunk: list, ...(native !== 1 ? {native} : {})};
    const bundle = rnd(5) === 0;
    for (const x of [a, b]) {
      if (bundle) { switches[x].channels["Po" + k] = {ports: ["t" + k, "u" + k], mode: "on"}; switches[x].vlans["Po" + k] = cfg; }
      else switches[x].vlans["t" + k] = cfg;
    }
    links.push([`S${a + 1}:t${k}`, `S${b + 1}:t${k}`]); if (bundle) links.push([`S${a + 1}:u${k}`, `S${b + 1}:u${k}`]);
    trunks.push({a, b, cfg, bundle});
  }
  for (const s of switches) if (!Object.keys(s.channels).length) delete s.channels;
  return {spec: {nodes: [...switches, ...hosts], links}, count, trunks, switches, oneNative};
}

/** Broadcast in every VLAN from every switch: the first VLAN that storms, or null. */
export function storms(net, count, vlans = VLANS) {
  let frames = 0;
  const tap = (node, iface, f) => { if (f.type === "arp" && ++frames > 1500) throw new Error("STORM"); };
  net.taps.add(tap);
  try {
    for (const v of vlans) for (let i = 1; i <= count; i++) {
      frames = 0;
      try { ping(net, `H${i}_${v}`, `10.0.${v}.250`, {timeout: 1, count: 1}); }
      catch (e) { if (e.message !== "STORM") throw e; return v; }
    }
    return null;
  } finally { net.taps.delete(tap); }
}

/** VLANs and switches that the cabling connects to S1 (each link allows the VLAN) but a ping does not reach. */
export function cut(net, {count, trunks}) {
  const out = [];
  for (const v of VLANS) {
    const seen = new Set([0]);
    for (let k = 0; k < count; k++) for (const t of trunks) {
      if (t.cfg.access !== undefined ? t.cfg.access !== v : !t.cfg.trunk.includes(v)) continue;
      if (seen.has(t.a)) seen.add(t.b); if (seen.has(t.b)) seen.add(t.a);
    }
    for (let i = 2; i <= count; i++) if (seen.has(i - 1) && !ping(net, `H1_${v}`, `10.0.${v}.${i}`, {timeout: 5}).ok) out.push(`${v}:S1-S${i}`);
  }
  return out;
}

export function compare(total, mix) {
  const found = {networks: total, storm: [], cut: []};
  for (let n = 1; n <= total; n++) {
    const m = make(n, mix), net = Network.fromSpec(m.spec);
    net.run(150);
    if (storms(net, m.count) !== null) found.storm.push(n); else if (cut(net, m).length) found.cut.push(n);
  }
  return found;
}

if (!process.env.NODE_TEST_CONTEXT && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [total = "400", mix = "mixed"] = process.argv.slice(2), r = compare(+total, mix);
  console.log(`${mix}: ${r.networks} networks, ${r.storm.length} with a broadcast storm, ${r.cut.length} with a VLAN cut off`);
  console.log("storm:", r.storm.join(" ")); console.log("cut:", r.cut.join(" "));
}
