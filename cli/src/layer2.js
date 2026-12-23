// What a layer 2 switch keeps from a project made when it routed: shown as comments, since none of it routes.
const UNUSED_ROUTE = /^ipv?6? route (?!0\.0\.0\.0 0\.0\.0\.0 |::\/0 )/;

export function layer2Config(lines) {
  const out = [];
  let routed = false;   // inside the block of a port saved as routed
  for (const line of lines) {
    if (/^(interface |!)/.test(line)) routed = false;
    if (line === " no switchport") { routed = true; out.push(" ! Nothing is routed through this port: this switch works at layer 2 only.", " ! no switchport"); }
    else if (routed && /^ ipv?6? address /.test(line)) out.push(` !${line}`);
    else if (UNUSED_ROUTE.test(line)) {
      if (!out.some(l => l.startsWith("! Kept"))) out.push("! Kept in this project but not used: this switch works at layer 2 only.");
      out.push(`! ${line}`);
    } else if (line !== "ip routing" && line !== "no ip routing") out.push(line);
  }
  return out;
}
