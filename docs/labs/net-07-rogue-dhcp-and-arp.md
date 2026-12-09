# Stop a rogue DHCP server and a false gateway claim

**Course:** NET, Computer Networking task list. **Topic:** Network attacks and defences. **Time:** about 40 minutes.

See why DHCP and ARP trust every answer by default, and use DHCP snooping and ARP inspection to trust only the right ports.

Task list:

- Describe TCP/IP protocol vulnerabilities.
- Evaluate issues that affect device security, such as physical security and network access.
- Evaluate the proper use of addressing technologies and addressing schemes, including: subnetting: classful vs. classless, NAT, PAT, SNAT, public vs. private, DHCP, addressing schemes (unicast, multicast, broadcast).

## The network

A workshop switch joins the real router R1, an unapproved server ROGUE that also answers DHCP, a PC named SPOOF that was given the router's address 10.90.9.1, and a new PC named VICTIM. DHCP and ARP have no login: a client takes the first answer it hears. The switch is cabled and has VLAN 90 on every port, but no protection.

| Device | Model | Role |
|---|---|---|
| SW1 | S8 | Workshop switch |
| R1 | R2 | Real router and DHCP server |
| ROGUE | SERVER | Unapproved DHCP server |
| SPOOF | PC | Device using the router's address |
| VICTIM | PC | New PC, gets its address by DHCP |

Cables:

- R1:GigabitEthernet0/0 to SW1:GigabitEthernet0/1
- ROGUE:GigabitEthernet0 to SW1:FastEthernet0/2
- SPOOF:FastEthernet0 to SW1:FastEthernet0/3
- VICTIM:FastEthernet0 to SW1:FastEthernet0/1

Addressing plan:

| Device | Port | Address | Role |
|---|---|---|---|
| R1 | Gi0/0 to SW1 Gi0/1 | 10.90.9.1/24 | real gateway; leases 10.90.9.100 to .109 |
| ROGUE | Gi0 to SW1 Fa0/2 | 10.90.9.66/24 | leases 10.90.9.200 to .209 with itself as gateway |
| SPOOF | Fa0 to SW1 Fa0/3 | 10.90.9.1/24 | uses the router's address |
| VICTIM | Fa0 to SW1 Fa0/1 | DHCP | new PC |

## Start

In Studio, choose **Stop a rogue DHCP server and a false gateway claim** in the Lab list, or open `examples/net-07-rogue-dhcp-and-arp/net-07-rogue-dhcp-and-arp.opr` with Open project. Every device is cabled and configured, but the network has faults you must find.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-07-rogue-dhcp-and-arp/spec.json DEVICE
```

## Tasks

1. **See the attack.** On VICTIM set the interface to DHCP and run `ipconfig /all`. Note the address, gateway and DHCP server. Compare them with the plan: a lease from 10.90.9.66 sends VICTIM's traffic to ROGUE.
2. **Trust only the router port.** On SW1 turn on DHCP snooping globally and for VLAN 90. Trust the port to R1, Gi0/1. Turn off option 82 insertion with `no ip dhcp snooping information option`, because the router in this lab does not read it. Snooping drops DHCP server replies that arrive on a port that is not trusted, and it records every lease it sees as a binding of address, MAC address and port.
3. **Check ARP against the bindings.** Turn on dynamic ARP inspection for VLAN 90 and trust Gi0/1. Inspection drops an ARP message whose address and MAC do not match a binding, so a device that has no lease cannot announce the router's address.
4. **Renew and test.** On VICTIM run `ipconfig /release` and `ipconfig /renew`. The lease should now come from R1. Then ping R1 from VICTIM and ping VICTIM from SPOOF. SPOOF's ARP messages count as drops in `show ip arp inspection` on SW1.

## Check your work

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
VICTIM> enable
VICTIM> ipconfig /all
```

You should see: VICTIM's lease comes from R1: an address in 10.90.9.100 to .109 and the real gateway.

```text
IP configuration for VICTIM

Adapter FastEthernet0
  Address source ... DHCP
  MAC address ...... 02:00:00:00:00:0f
  IPv4 address ..... 10.90.9.100
  Subnet mask ...... 255.255.255.0
  Default gateway .. 10.90.9.1
  DHCP state ....... bound
  DHCP server ...... 10.90.9.1
  Lease time ....... 3600 s
  Lease expires in . 3579 s
  Renew in (T1) .... 1779 s
  Rebind in (T2) ... 3129 s
...
```

```console
SW1> enable
SW1> show ip dhcp snooping
```

You should see: Gi0/1 is trusted and snooping has dropped server replies that came in on Fa0/2.

```console
SW1> show ip dhcp snooping binding
```

You should see: SW1 recorded VICTIM's lease on Fa0/1.

```text
MAC address        IP address   Lease left (s)  Type           VLAN  Interface
02:00:00:00:00:0f  10.90.9.100  3579            dhcp-snooping  90    Fa0/1
Total number of bindings: 1
```

```console
VICTIM> ping 10.90.9.1
```

You should see: VICTIM reaches the real router.

```console
SPOOF> enable
SPOOF> ping 10.90.9.10
```

You should see: SPOOF sends ARP messages for VICTIM and gets no answer. The counter in the next check shows what inspection did with them.

```console
SW1> show ip arp inspection
```

You should see: For VLAN 90 the dropped ARP counter is above zero.

## If a check fails

- If VICTIM still leases from 10.90.9.66, check that snooping is on for VLAN 90 and that only Gi0/1 is trusted, then run `ipconfig /release` and `ipconfig /renew` again.
- If VICTIM gets no lease, check that Gi0/1 is trusted: without it, the replies from R1 are dropped too.

## The fixes

The faults and the fix for every device are in [answer.cfg](../../examples/net-07-rogue-dhcp-and-arp/answer.cfg). Compare it with what you typed using `show running-config`.

## Go further

- Move the real router to Fa0/2 and ROGUE to Gi0/1 on SW1 and explain what changes. Which port does snooping now trust?
