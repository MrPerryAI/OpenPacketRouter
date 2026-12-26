#!/usr/bin/env bash
# Run the root/namespace validations inside a privileged Linux container, never with sudo on the Mac.
#   validate/docker/run.sh            # all kernel validations (validate/l3 + poc/storm-math run_kernel.py)
#   validate/docker/run.sh l3         # just the engine-vs-Linux L3 check
#   validate/docker/run.sh storm      # just the storm-math kernel-bridge check
#   validate/docker/run.sh links      # just the link-shaping (tbf) check
#   validate/docker/run.sh services   # just the server-services check (syslog via util-linux logger, NTP via ntpdate)
#   validate/docker/run.sh wireless   # RADIUS vs FreeRADIUS and WLAN forwarding vs Linux bridges
#   validate/docker/run.sh tftp       # TFTP client and server against Linux tools
#   validate/docker/run.sh ftp        # FTP against vsftpd and ftplib
#   validate/docker/run.sh pppoe      # PPPoE client and server against pppd and pppoe-server, and a line that stops delivering
#   validate/docker/run.sh mqtt       # MQTT broker and clients against mosquitto
#   validate/docker/run.sh modbus     # Modbus TCP against pymodbus and mbpoll
#   validate/docker/run.sh tcp        # just the TCP check (python sockets)
#   validate/docker/run.sh dhcp       # just the DHCP check (dnsmasq + udhcpc)
#   validate/docker/run.sh dns        # DNS record types and response codes against dnsmasq
#   validate/docker/run.sh ospf       # just the OSPFv2 check (FRRouting ospfd)
#   validate/docker/run.sh bgp        # just the BGP-4 check (FRRouting bgpd)
#   validate/docker/run.sh eigrp      # just the EIGRP check (FRRouting eigrpd)
#   validate/docker/run.sh lldp       # just the LLDP check (lldpd)
#   validate/docker/run.sh vrrp       # just the VRRP check (keepalived)
#   validate/docker/run.sh rip        # just the RIPv2 check (FRRouting ripd)
#   validate/docker/run.sh acl        # just the access-list check (nftables)
#   validate/docker/run.sh nat        # just the NAT check (nftables masquerade/snat/dnat)
#   validate/docker/run.sh firewall   # just the firewall check (nftables zones, conntrack, a port scan)
#   validate/docker/run.sh span       # just the port-mirroring check (tc mirred)
#   validate/docker/run.sh hub        # just the hub check (a Linux bridge that floods everything)
#   validate/docker/run.sh gre        # just the GRE tunnel check (ip link type gre)
#   validate/docker/run.sh ipsec      # just the ESP check (ip xfrm)
#   validate/docker/run.sh ripng      # just the RIPng check (FRRouting ripngd)
#   validate/docker/run.sh ospf6      # just the OSPFv3 check (FRRouting ospf6d)
#   validate/docker/run.sh frrstatic  # just the static-route proof of the FRR rendering (zebra + staticd)
#   validate/docker/run.sh acl6       # IPv6 on SVIs and routed ports, with nftables access lists
#   validate/docker/run.sh dhcp6      # router advertisements and DHCPv6 against radvd and dnsmasq
#   validate/docker/run.sh ipv6       # just the IPv6 check (addresses, neighbor discovery, ICMPv6 echo, static routes)
#   validate/docker/run.sh cli        # the device CLI's Linux rendering vs the engine (validate/cli)
#   validate/docker/run.sh intervlan  # just the inter-VLAN routing check (subinterfaces + SVIs)
#   validate/docker/run.sh aging      # just the MAC-aging check (kernel bridge ageing_time)
#   validate/docker/run.sh tcn        # just the spanning-tree topology-change check (TCN BPDUs, aging)
#   validate/docker/run.sh lacp       # just the link-aggregation check (kernel bond, mode 802.3ad)
#   validate/docker/run.sh igmp       # just the IGMP snooping check (kernel bridges with multicast snooping and a querier)
#   validate/docker/run.sh full       # every check in CLAUDE.md except the browser smoke test
#   validate/docker/run.sh -- CMD...  # any command, as root, in /repo (e.g. python3 validate/l2/run_kernel_l2.py)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
IMAGE="${OPR_VALIDATE_IMAGE:-openpacketrouter-validate}"
docker build -q -t "$IMAGE" "$ROOT/validate/docker" >/dev/null

l3='python3 validate/l3/run_kernel_l3.py'
l2='python3 validate/l2/run_kernel_l2.py'
storm='cd poc/storm-math && python3 run_kernel.py'
links='python3 validate/links/run_kernel_links.py'
dhcp='python3 validate/dhcp/run_kernel_dhcp.py'
dns='python3 validate/dns/run_kernel_dns.py'
tftp='python3 validate/tftp/run_kernel_tftp.py'
ftp='python3 validate/ftp/run_kernel_ftp.py'
wireless='python3 validate/wireless/run_kernel_wireless.py'
tcp='python3 validate/tcp/run_kernel_tcp.py'
pppoe='python3 validate/pppoe/run_kernel_pppoe.py'
services='python3 validate/services/run_kernel_services.py'
mqtt='python3 validate/mqtt/run_mqtt.py'
modbus='python3 validate/modbus/run_modbus.py'
cli='python3 validate/cli/run_kernel_cli.py'
intervlan='python3 validate/intervlan/run_kernel_intervlan.py'
ospf='python3 validate/ospf/run_kernel_ospf.py'
lldp='python3 validate/lldp/run_kernel_lldp.py'
aging='python3 validate/aging/run_kernel_aging.py'
rip='python3 validate/rip/run_kernel_rip.py'
bgp='python3 validate/bgp/run_kernel_bgp.py'
eigrp='python3 validate/eigrp/run_kernel_eigrp.py'
tcn='python3 validate/tcn/run_kernel_tcn.py'
acl='python3 validate/acl/run_kernel_acl.py'
lacp='python3 validate/lacp/run_kernel_lacp.py'
igmp='python3 validate/igmp/run_kernel_igmp.py'
nat='python3 validate/nat/run_kernel_nat.py'
firewall='python3 validate/firewall/run_kernel_firewall.py'
span='python3 validate/span/run_kernel_span.py'
hub='python3 validate/hub/run_kernel_hub.py'
gre='python3 validate/gre/run_kernel_gre.py'
ipsec='python3 validate/ipsec/run_kernel_ipsec.py'
ipv6='python3 validate/ipv6/run_kernel_ipv6.py'
vrrp='python3 validate/vrrp/run_kernel_vrrp.py'
ripng='python3 validate/ripng/run_kernel_ripng.py'
acl6='python3 validate/ipv6/run_routing6.py ipv6-switch-acl'
dhcp6='python3 validate/ipv6/run_routing6.py ipv6-dhcp'
ospf6='python3 validate/ospf6/run_kernel_ospf6.py'
frrstatic='python3 validate/frr-static/run_frr_static.py'
full='set -e; python3 tools/build_web.py --check; (cd poc/storm-math && python3 -m pytest -q); python3 -m pytest -q tests; (cd engine && npm test); (cd cli && npm test); '"$l3"'; '"$l2"'; '"$links"'; '"$dhcp"'; '"$dns"'; '"$tcp"'; '"$tftp"'; '"$ftp"'; '"$mqtt"'; '"$modbus"'; '"$wireless"'; '"$cli"'; '"$intervlan"'; '"$ospf"'; '"$lldp"'; '"$aging"'; '"$rip"'; '"$bgp"'; '"$eigrp"'; '"$tcn"'; '"$acl"'; '"$lacp"'; '"$igmp"'; '"$nat"'; '"$firewall"'; '"$span"'; '"$hub"'; '"$pppoe"'; '"$gre"'; '"$ipsec"'; '"$ipv6"'; '"$acl6"'; '"$dhcp6"'; '"$ospf6"'; '"$services"'; '"$vrrp"'; '"$ripng"'; '"$frrstatic"'; ('"$storm"')'

case "${1:-all}" in
  l3)    cmd="$l3" ;;
  l2)    cmd="$l2" ;;
  storm) cmd="$storm" ;;
  links) cmd="$links" ;;
  dhcp)  cmd="$dhcp" ;;
  dns)   cmd="$dns" ;;
  tftp)  cmd="$tftp" ;;
  wireless) cmd="$wireless" ;;
  pppoe) cmd="$pppoe" ;;
  tcp)   cmd="$tcp" ;;
  ftp)   cmd="$ftp" ;;
  mqtt)  cmd="$mqtt" ;;
  modbus) cmd="$modbus" ;;
  services) cmd="$services" ;;
  cli)   cmd="$cli" ;;
  intervlan) cmd="$intervlan" ;;
  ospf)  cmd="$ospf" ;;
  lldp)  cmd="$lldp" ;;
  aging) cmd="$aging" ;;
  rip)   cmd="$rip" ;;
  bgp)   cmd="$bgp" ;;
  eigrp) cmd="$eigrp" ;;
  tcn)   cmd="$tcn" ;;
  acl)   cmd="$acl" ;;
  lacp)  cmd="$lacp" ;;
  igmp)  cmd="$igmp" ;;
  nat)   cmd="$nat" ;;
  firewall) cmd="$firewall" ;;
  span)  cmd="$span" ;;
  hub)   cmd="$hub" ;;
  gre)   cmd="$gre" ;;
  ipsec) cmd="$ipsec" ;;
  ipv6)  cmd="$ipv6" ;;
  ripng) cmd="$ripng" ;;
  acl6)  cmd="$acl6" ;;
  dhcp6) cmd="$dhcp6" ;;
  ospf6) cmd="$ospf6" ;;
  frrstatic) cmd="$frrstatic" ;;
  vrrp)  cmd="$vrrp" ;;
  all)   cmd="set -e; $l3; $l2; $links; $dhcp; $dns; $tcp; $tftp; $ftp; $mqtt; $modbus; $wireless; $cli; $intervlan; $ospf; $lldp; $aging; $rip; $bgp; $eigrp; $tcn; $acl; $lacp; $igmp; $nat; $firewall; $span; $hub; $pppoe; $gre; $ipsec; $ipv6; $acl6; $dhcp6; $ospf6; $services; $vrrp; $ripng; $frrstatic; ($storm)" ;;
  full)  cmd="$full" ;;
  --)    shift; cmd="$*" ;;
  *)     echo "usage: $0 [l3|l2|links|dhcp|dns|tcp|ftp|mqtt|modbus|wireless|tftp|cli|intervlan|ospf|lldp|aging|rip|bgp|eigrp|tcn|acl|lacp|igmp|nat|firewall|span|hub|pppoe|gre|ipsec|ipv6|acl6|dhcp6|services|vrrp|ripng|ospf6|frrstatic|storm|all|full|-- CMD...]" >&2; exit 2 ;;
esac

# --privileged: namespaces, veth, bridges, qdiscs and sysctls need CAP_SYS_ADMIN/CAP_NET_ADMIN.
# --rm: nothing persists; every run starts clean. PYTHONDONTWRITEBYTECODE keeps root-owned
# __pycache__ files out of the bind-mounted checkout.
exec docker run --rm --privileged -e PYTHONDONTWRITEBYTECODE=1 -e GITHUB_ACTIONS -e OSPF_RENDER -e RIP_RENDER -e RIPNG_RENDER -e VRRP_RENDER -e IGMP_RENDER -e IPV6_RENDER -e BGP_RENDER -e EIGRP_RENDER \
  -v "$ROOT":/repo -w /repo "$IMAGE" bash -c "$cmd"
