// A router or switch that is told to follow an NTP server (management.ntp.servers) asks it with real client packets (RFC 5905 mode 3, 48 bytes,
// UDP 123) a few seconds after it starts and then every 64 seconds. The first valid answer makes the device synchronized at the server's stratum + 1.
// Teaching model: a real client waits for several agreeing answers before it trusts a source, and the simulated clock has no wall time to adjust, so
// only the state (which server, its stratum, whether it answered) is kept.
import {NTP_SIZE} from "./apps.js";

export const NTP_FIRST_POLL = 5, NTP_POLL = 64, NTP_TIMEOUT = 2;

export function startNtpClient(node, cfg) {
  const net = node.net, servers = cfg?.servers || [];
  if (node.ntpClient && JSON.stringify(node.ntpClient.servers.map(s => s.address)) === JSON.stringify(servers)) return;   // unchanged: it keeps its state
  node.ntpClient = null;   // an old poll loop sees this and stops
  if (!servers.length || !net) return;
  const state = node.ntpClient = {servers: servers.map(address => ({address, stratum: null, polls: 0, answers: 0, lastPoll: null, reachable: false})), synced: null};
  const poll = () => {
    if (node.ntpClient !== state) return;
    for (const s of state.servers) {
      const sport = node.nextPort++;
      let done = false;
      const finish = ok => {
        if (done) return; done = true;
        node.udpHandlers.delete(sport);
        s.reachable = ok;
        if (!ok && state.synced === s.address) state.synced = null;
      };
      node.udpHandlers.set(sport, payload => {
        const n = payload && payload.ntp;
        if (!n || n.mode !== 4 || !n.stratum) return finish(false);
        s.stratum = n.stratum; s.answers++;
        if (!state.synced || state.synced === s.address) state.synced = s.address;
        node.log("ntp", `answer from ${s.address}: stratum ${n.stratum}`);
        finish(true);
      });
      s.polls++; s.lastPoll = net.time;
      const sent = node.sendIp({dst: s.address, ttl: 64, proto: "udp", udp: {sport, dport: 123, payload: {ntp: {li: 0, vn: 4, mode: 3, stratum: 0, poll: 6, tx: net.time}}, size: NTP_SIZE}});
      if (!sent) { finish(false); continue; }
      net._after(NTP_TIMEOUT, () => finish(false), true);
    }
    net._after(NTP_POLL, poll, true);
  };
  net._forDevice(node, () => net._after(NTP_FIRST_POLL, poll, true));
}

/** What `show ntp status` and `show ntp associations` report. */
export function ntpClientState(node) {
  const c = node.ntpClient;
  if (!c) return null;
  const syncedServer = c.servers.find(s => s.address === c.synced);
  return {synchronized: !!syncedServer, stratum: syncedServer ? syncedServer.stratum + 1 : 16, reference: syncedServer ? syncedServer.address : null,
    servers: c.servers.map(s => ({address: s.address, stratum: s.stratum, reachable: s.reachable, polls: s.polls, answers: s.answers, selected: s.address === c.synced}))};
}
