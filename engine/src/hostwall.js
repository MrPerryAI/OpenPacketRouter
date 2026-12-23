// The firewall of a PC or server (services.hostFirewall), checked where a packet leaves the device and where one arrives for it.
//   {enabled, incoming: "allow" | "block", rules: [{action, direction: "in" | "out", protocol: "tcp" | "udp" | "icmp", port, remote}]}
// The first matching rule decides. With no match, incoming traffic takes `incoming` (default allow) and outgoing traffic passes.
// `port` is the destination port; `remote` is the other computer (the sender of incoming traffic, the destination of outgoing).
// It keeps track of what it has let through, so the answers to it pass without a rule: replies of the same connection, and the
// ICMP errors about its packets. IPv4 only. A teaching model, not compared with a real firewall.

const TCP_IDLE = 3600, IDLE = 120;   // seconds a connection is remembered after its last packet

/** False when the firewall drops the packet. `direction` is "in" or "out". */
export function hostFirewallPasses(node, p, direction) {
  const config = node.services?.hostFirewall;
  if (!config?.enabled) return true;
  const out = direction === "out";
  if (node.owns(p.src) && node.owns(p.dst)) return true;   // the computer talking to itself
  const flows = node.wallFlows ||= new Map(), now = node.net.time, remote = out ? p.dst : p.src;
  const segment = p.tcp || p.udp || {};
  const live = key => flows.get(key)?.until > now && flows.get(key);

  const about = p.proto === "icmp" && p.icmp.orig;   // an ICMP error names the packet it is about
  if (about) {
    const mine = !out;   // an incoming error is about a packet of ours, an outgoing one about a packet we received
    if (live(flowKey(about.proto, mine ? about.dst : about.src, mine ? about.sport : about.dport, mine ? about.dport : about.sport, about.id))) return true;
  }
  const key = flowKey(p.proto, remote, out ? segment.sport : segment.dport, out ? segment.dport : segment.sport, p.icmp?.id);
  const flow = live(key);
  const answer = flow && flow.opened !== direction && p.tcp?.flags !== "S" && !(p.proto === "icmp" && p.icmp.type !== 0);

  if (!answer) {
    const rules = config.rules || [];
    const index = rules.findIndex(r => (r.direction ?? "in") === direction && (!r.protocol || r.protocol === p.proto) &&
      (!r.port || r.port === segment.dport) && (!r.remote || r.remote === remote));
    if (index >= 0) (node.wallHits ||= new Map()).set(index, (node.wallHits.get(index) || 0) + 1);
    if ((rules[index]?.action ?? (out ? "allow" : config.incoming)) === "block") {
      node.log("drop", `firewall: ${p.proto.toUpperCase()} ${p.src} → ${p.dst}${segment.dport ? ` port ${segment.dport}` : ""} blocked by ${index >= 0 ? `rule ${index + 1}` : "the default for incoming traffic"}`);
      return false;
    }
  }
  if (!about) flows.set(key, {opened: answer ? flow.opened : direction, until: now + (p.proto === "tcp" ? TCP_IDLE : IDLE)});
  return true;
}

const flowKey = (proto, remote, localPort, remotePort, id) => [proto, remote, localPort, remotePort, id].join("|");

/** Packets matched by each rule, in rule order. */
export const hostFirewallHits = node => (node.services?.hostFirewall?.rules || []).map((_, i) => node.wallHits?.get(i) || 0);
