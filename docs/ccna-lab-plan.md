# CCNA lab plan

The lab set follows the order of the three CCNA courses. Each lab is one file in `tools/ccna-labs/`, named `itn-NN-…`, `srwe-NN-…` or `ensa-NN-…`. `node tools/gen-ccna-labs.mjs` turns the files into the start project, the answer file and the student guide, and `cli/test/ccna-labs.test.js` applies every answer and checks the results the guide lists. To add a lab, copy a finished file, change it, and run `node tools/ccna-labs/try.mjs <id>` until it exits 0.

Rules for a lab: the start network is cabled and has no configuration; the guide names the work, and the answer holds the commands; every check in the guide is a command whose result the test verifies; no text is copied from vendor course material.

## Done

| Course | Topic | Lab |
|---|---|---|
| ITN | Device basics | itn-01-first-config, itn-02-ssh-access |
| ITN | Addressing | itn-03-ipv4-addressing, itn-04-subnetting, itn-06-ipv6-addressing, itn-07-ipv6-slaac |
| ITN | Ethernet and ARP | itn-05-arp-and-mac |
| ITN | Testing and services | itn-08-ping-and-traceroute, itn-09-dns-and-dhcp-client |
| SRWE | Switching | srwe-01-switch-basics, srwe-02-vlans, srwe-03-trunks |
| SRWE | Inter-VLAN routing | srwe-04-router-on-a-stick, srwe-05-svi-intervlan |
| SRWE | Spanning tree and EtherChannel | srwe-06-stp-root, srwe-07-rapid-pvst, srwe-08-etherchannel |
| SRWE | Discovery, DHCP, static routes | srwe-09-cdp-lldp, srwe-10-dhcpv4-server, srwe-11-dhcpv4-relay, srwe-12-static-and-default-routes |
| SRWE | Switch security | srwe-13-port-security, srwe-14-dhcp-snooping |
| SRWE | Wireless LANs | srwe-15-wireless-lan |
| ENSA | OSPF | ensa-01-ospf-single-area, ensa-02-ospf-tuning, ensa-09-wan-serial-and-ospf |
| ENSA | ACLs and NAT | ensa-03-standard-acl, ensa-04-extended-acl, ensa-05-static-nat, ensa-06-pat-overload |
| ENSA | Management | ensa-07-ntp-and-syslog, ensa-08-device-hardening, ensa-10-tftp-backup |
| ENSA | WAN routing extension | ensa-11-ebgp-basics |

EIGRP configuration is covered in Cisco’s [CCNP ENARSI course](https://www.cisco.com/site/us/en/learn/training-certifications/training/courses/enarsi.html). For practice beyond the CCNA lab set, use [EIGRP failover](labs/eigrp-failover.md) and [EIGRP and OSPF redistribution](labs/eigrp-ospf-border.md).

## To do

These need features that other tracks are still building, or that the simulator does not have.

- TODO srwe: first-hop redundancy with HSRP (VRRP has a demo lab, `vrrp-gateway`, but no CCNA-order lab yet).
- TODO ensa: dynamic NAT with a pool. The CLI refuses pools today.
- TODO ensa: OSPFv3 lab after IPv6 OSPF is available.
- TODO ensa: network programmability and REST labs. Not planned for the simulator.
