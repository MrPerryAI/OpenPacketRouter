// What a PC or server has open on the network, as `netstat` lists it: its TCP connections (tcp.js keeps them on the node) and the
// ports its services answer on. Nothing here changes the node.
import {managementPort, remoteLineOpen} from "./management.js";
import {tftpEnabled, TFTP_PORT} from "./tftp.js";
import {RADIUS_PORT, RADIUS_ACCT_PORT} from "./radius.js";
import {TACACS_PORT} from "./tacacs.js";
import {PROXY_PORT, congestionInfo} from "./tcp.js";

const sorted = ports => [...new Set(ports.map(Number))].sort((a, b) => a - b);

export function sockets(node) {
  const s = node.services || {};
  const tcp = [...Object.keys(s.tcp || {}), ...(s.ftp ? [21] : []), ...(s.mail ? [25, 110] : []), ...(s.tacacs ? [TACACS_PORT] : []), ...(s.balancer ? [80] : []), ...(s.filter ? [PROXY_PORT] : []),
    ...(node.tcpApps?.keys() ?? []), ...["ssh", "telnet"].filter(p => remoteLineOpen(node, p)).map(managementPort)];
  const udp = [...(s.dns ? [53] : []), ...(s.dhcp || s.dhcpRelay ? [67] : []), ...(tftpEnabled(s.tftp) ? [TFTP_PORT] : []), ...(s.ntp ? [123] : []),
    ...(s.syslog ? [514] : []), ...(s.radius ? [RADIUS_PORT, RADIUS_ACCT_PORT] : []), ...Object.keys(s.udp || {})];
  const connections = [...(node.tcpConns?.values() ?? [])].map(c => ({localAddress: c.laddr, localPort: c.lport, remoteAddress: c.raddr, remotePort: c.rport, state: c.state, ...congestionInfo(c)}));
  return {connections, tcp: sorted(tcp), udp: sorted(udp)};
}
