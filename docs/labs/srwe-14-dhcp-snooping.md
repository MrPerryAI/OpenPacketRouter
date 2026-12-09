# Filter DHCP replies and validate ARP

**Course:** SRWE, Switching, Routing and Wireless Essentials. **Topic:** Switch security. **Time:** about 30 minutes.

Keep a client on an authorised lease and verify that unbound ARP is dropped on access ports.

Task list:

- Evaluate issues that affect device security, such as physical security and network access.
- Describe TCP/IP protocol vulnerabilities.

## The network

A media workshop uses its router to lease addresses to workstations. The router, a second DHCP server, a DHCP client and a PC with a fixed address are cabled to one switch. The second server represents a device that was connected without the workshop's approval.

| Device | Model | Role |
|---|---|---|
| SW1 | S8 | Workshop switch |
| R1 | R2 | Authorised DHCP server |
| EXTRA | SERVER | Unapproved DHCP server |
| CLIENT | PC | DHCP workstation |
| FIXED | PC | Fixed-address test PC |

Cables:

- R1:GigabitEthernet0/0 to SW1:GigabitEthernet0/1
- EXTRA:GigabitEthernet0 to SW1:FastEthernet0/2
- CLIENT:FastEthernet0 to SW1:FastEthernet0/1
- FIXED:FastEthernet0 to SW1:FastEthernet0/3

Addressing plan:

| Device | Interface | Address |
|---|---|---|
| R1 | Gi0/0 | 10.34.34.1/24 |
| EXTRA | Gi0 | 10.34.34.2/24 |
| CLIENT | Fa0 | DHCP in 10.34.34.0/24 |
| FIXED | Fa0 | 10.34.34.50/24 |

## Start

In Studio, choose **Filter DHCP replies and validate ARP** in the Lab list, or open `examples/srwe-14-dhcp-snooping/srwe-14-dhcp-snooping.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/srwe-14-dhcp-snooping/spec.json DEVICE
```

## Tasks

1. **Set up both DHCP servers.** Address and enable the server-facing interfaces from the plan. On R1 create pool WORKSHOP with range 10.34.34.100 through 10.34.34.109 and gateway 10.34.34.1. On EXTRA create pool EXTRA with range 10.34.34.200 through 10.34.34.209 and gateway 10.34.34.2.
2. **Filter DHCP replies.** Set the four cabled SW1 ports to access VLAN 34. Enable DHCP snooping globally and for VLAN 34. Trust DHCP replies only on Gi0/1, the link to R1. Turn off option 82 insertion for this LAN with `no ip dhcp snooping information option`.
3. **Validate ARP in VLAN 34.** Enable dynamic ARP inspection for VLAN 34. Trust ARP on Gi0/1 because R1 uses a fixed address. Set CLIENT to DHCP and give FIXED its static address with no gateway.
4. **Test the two controls.** Find CLIENT's lease and the dropped DHCP replies on SW1. Ping R1 from each PC and compare the results with the ARP inspection counters.

## Check your work

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
CLIENT> enable
CLIENT> ping 10.34.34.1
```

You should see: The client reaches R1 using its authorised lease.

```console
FIXED> enable
FIXED> ping 10.34.34.1
```

You should see: ARP inspection stops the unbound PC from resolving R1.

```console
SW1> enable
SW1> show ip dhcp snooping
```

You should see: Gi0/1 is trusted and snooping has dropped DHCP server traffic on Fa0/2.

```console
SW1> show ip dhcp snooping binding
```

You should see: The binding for 10.34.34.100 belongs to VLAN 34 on the client port.

```text
MAC address        IP address    Lease left (s)  Type           VLAN  Interface
02:00:00:00:00:0e  10.34.34.100  3575            dhcp-snooping  34    Fa0/1
Total number of bindings: 1
```

```console
SW1> show ip arp inspection
```

You should see: For VLAN 34, both the forwarded and dropped ARP counters are above zero.

```text
Dynamic ARP inspection is on for VLAN 34. An ARP packet from an untrusted port is forwarded only if its sender MAC and IP match a snooping binding on that port.
Rate limit on untrusted ports: 15 packets per second unless set; over it the port is err-disabled (arp-inspection).

VLAN  Forwarded  Dropped
34    1          3
```

## If a check fails

- If CLIENT gets no lease, check the server range and DHCP trust on Gi0/1. If the lease exists but the gateway fails, check the gateway port's ARP trust.

## The finished configuration

The answer for every device is in [answer.cfg](../../examples/srwe-14-dhcp-snooping/answer.cfg). Compare it with what you typed using `show running-config`.

## Go further

- Switch FIXED Fa0 to DHCP and repeat its ping after confirming a new snooping binding.
