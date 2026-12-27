// Neighbor entries age (ARP and IPv6 neighbor discovery).
//
// Hosts, servers and every IPv6 neighbor table follow the Linux kernel (net/core/neighbour.c, with the defaults of arp_tbl in net/ipv4/arp.c and
// nd_tbl in net/ipv6/ndisc.c; RFC 4861 describes the same states):
//   reachable  an answer to our own request arrived in the last 30 s (base_reachable_time; the kernel picks 15 to 45 s at random, this model uses 30)
//   stale      older than that, or learned from the neighbor's own request: still used
//   delay      a stale entry was used: 5 s (delay_first_probe_time) for something else to confirm it (a TCP acknowledgement does)
//   probe      3 requests (ucast_solicit) to that address only, 1 s apart (retrans_time); no answer and the entry is removed
// The kernel keeps unused stale entries while a table has fewer than 128 (gc_thresh1), so they stay here. There is no timer until an entry is used.
//
// Routers, and switches with a management address, keep an IPv4 ARP entry for 4 hours (`arp timeout` 14400 s, the Cisco IOS default, IOS IP
// Addressing Services command reference), counted from the last ARP heard from that address; `arp timeout 0` keeps it for good.

//
// The kernel's timer for the 5 s fires late: a timer that far ahead is rounded up to the next step of the timer wheel (kernel/time/timer.c), 256 ms
// apart at 250 ticks a second. Measured on 6.12: 0.04 to 0.25 s late. So a confirmation in the first moments after the entry was used is already
// more than 5 s old when the timer looks, and the address is asked anyway: a short exchange on a LAN is followed by one ARP request.
const LATE = 0.125;

export const REACHABLE = 30, DELAY = 5, RETRANS = 1, PROBES = 3;
export const ARP_TIMEOUT = 14400;

const confirmed = (net, e, within) => e.confirmed !== undefined && net.time - e.confirmed <= within;
export const nudState = (net, e) => e.checking ?? (confirmed(net, e, REACHABLE) ? "reachable" : "stale");

/** Entry `e` was just used to send. `current()` is the entry in the table now (another object once the address answered or changed),
 *  `probe()` sends one request to that address only, `failed()` removes the entry. */
export function nudUsed(net, e, current, probe, failed) {
  if (e.checking) return;
  const age = e.confirmed === undefined ? Infinity : net.time - e.confirmed;
  const delay = net.delayFirstProbe ?? DELAY;   // (a comparison may set it, as it sets the kernel's delay_first_probe_time)
  if (age <= REACHABLE - delay) return;   // still reachable when the delay would be over
  e.checking = "delay";
  const tick = sent => {
    if (current() !== e) return;
    if (confirmed(net, e, delay)) { delete e.checking; return; }
    if (sent === PROBES) return failed();
    e.checking = "probe"; probe();
    net._after(RETRANS, () => tick(sent + 1), true, true);
  };
  net._after(Math.max(0, REACHABLE - age) + delay + LATE, () => tick(0), true, true);   // quiet: waiting for this does not hold back settle()
}
