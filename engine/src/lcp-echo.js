// LCP echo (RFC 1661 clause 5.8): how a PPP link notices that the line has failed somewhere it cannot see. The timers are the ones a
// router uses by default on an IOS interface (`keepalive`: every 10 s, 5 unanswered), counted the way Linux pppd counts them for
// lcp-echo-interval and lcp-echo-failure: at each tick, give up if 5 are already unanswered, else send another.
// The dialer and server ends of PPPoE (pppoe.js) and PPP on a serial line both use this.
export const ECHO_INTERVAL = 10, ECHO_FAILURE = 5;

/**
 * Keep asking while `alive()` holds. `state.pending` counts the requests with no reply; set it to 0 when a reply arrives.
 * `wait` puts the first request one interval from now.
 */
export function lcpEcho(net, state, {alive, send, fail}, wait = false) {
  state.pending = 0;
  let id = 0;
  const tick = () => {
    if (!alive()) return;
    if (state.pending >= ECHO_FAILURE) { state.pending = 0; fail(); }
    if (!alive()) return;
    state.pending++;
    send({protocol: "lcp", code: "Echo-Request", id: ++id & 255});
    net._after(ECHO_INTERVAL, tick, true);
  };
  if (wait) net._after(ECHO_INTERVAL, tick, true); else tick();
}

/**
 * PPP on a serial line: each end asks the other. With no answer the line protocol goes down (the carrier stays), and it comes back
 * with the first reply. A teaching model, like the rest of the serial line (cable.js).
 */
export function serialKeepalive(node, iface) {
  const state = iface.keepalive = {pending: 0};
  const running = () => iface.serial.encap === "ppp" && !!iface.link?.up && !iface.adminDown;
  const set = dead => {
    if (!!iface.serial.dead === dead) return;
    iface.serial.dead = dead;
    node.log("ppp", `${iface.name}: line protocol ${dead ? "down, the other end does not answer" : "up"}`);
    node.linkChange(iface.name, !dead);
  };
  const tick = () => {
    if (!running()) { state.pending = 0; if (iface.serial.encap !== "ppp") set(false); }
    // unlike a dialled session, the line stays and is asked again for as long as it has carrier
    else {
      if (state.pending >= ECHO_FAILURE) set(true);
      state.pending++;
      node.sendLcp(iface, {protocol: "lcp", code: "Echo-Request", id: state.pending & 255});
    }
    node.net._after(ECHO_INTERVAL, tick, true);
  };
  state.reply = () => { state.pending = 0; set(false); };
  node.net._after(ECHO_INTERVAL, tick, true);
}
