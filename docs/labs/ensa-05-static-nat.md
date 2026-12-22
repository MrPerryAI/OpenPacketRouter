# Publish a server with static NAT

**Course:** ENSA, Enterprise Networking, Security and Automation. **Topic:** IPv4 address translation. **Time:** about 20 minutes.

Make an inside server reachable from the outside by its assigned public address.

Task list:

- Evaluate the proper use of addressing technologies and addressing schemes, including: subnetting: classful vs. classless, NAT, PAT, SNAT, public vs. private, DHCP, addressing schemes (unicast, multicast, broadcast).

## The network

A surveying firm keeps its reports server on a private subnet. The server plugs into the inside port of the edge router, and a partner's test PC plugs into the outside port.

| Device | Model | Role |
|---|---|---|
| EDGE | R2 | NAT router |
| REPORTS | SERVER | Inside server |
| PARTNER | PC | Outside test PC |

Cables:

- EDGE:GigabitEthernet0/0 to REPORTS:GigabitEthernet0
- EDGE:GigabitEthernet0/1 to PARTNER:FastEthernet0

Addressing plan:

| Device | Interface or mapping | Address | Default gateway |
|---|---|---|---|
| EDGE | Gi0/0 | 10.15.1.1/24 |  |
| EDGE | Gi0/1 | 203.0.113.1/24 |  |
| REPORTS | Gi0 | 10.15.1.10/24 | 10.15.1.1 |
| REPORTS | Static outside address | 203.0.113.10 |  |
| PARTNER | Fa0 | 203.0.113.50/24 |  |

## Start

In Studio, choose **Publish a server with static NAT** in the Lab list, or open `examples/ensa-05-static-nat/ensa-05-static-nat.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/ensa-05-static-nat/spec.json DEVICE
```

## Tasks

1. **Address the devices.** Use the addresses and gateway in the plan. Leave PARTNER with only its directly connected network. Use 203.0.113.10 for the NAT mapping in the final step.
2. **Identify the NAT sides.** On EDGE, mark Gi0/0 as inside and Gi0/1 as outside.
3. **Add a fixed mapping.** Translate 10.15.1.10 to 203.0.113.10 with a static inside source rule. Confirm that PARTNER can ping the mapped address and REPORTS can ping PARTNER.
   Hint: Enter the private address first in `ip nat inside source static`.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
PARTNER> enable
PARTNER> ping 203.0.113.10
```

You should see: PARTNER reaches the mapped address.

```console
PARTNER> ping 10.15.1.10
```

You should see: PARTNER has no route to the private address.

```console
REPORTS> enable
REPORTS> ping 203.0.113.50
```

You should see: REPORTS reaches PARTNER and receives a reply.

```console
EDGE> enable
EDGE> show ip nat translations
```

You should see: The inside global and inside local addresses appear as a permanent mapping.

```text
Proto  Inside global    Inside local   Outside local    Outside global   Expires in
---    203.0.113.10     10.15.1.10     ---              ---              never
icmp   203.0.113.10:1   10.15.1.10:1   203.0.113.50:1   203.0.113.50:1   29s
icmp   203.0.113.10:2   10.15.1.10:2   203.0.113.50:2   203.0.113.50:2   30s
icmp   203.0.113.10:3   10.15.1.10:3   203.0.113.50:3   203.0.113.50:3   30s
icmp   203.0.113.10:4   10.15.1.10:4   203.0.113.50:4   203.0.113.50:4   30s
icmp   203.0.113.10:9   10.15.1.10:9   203.0.113.50:9   203.0.113.50:9   30s
icmp   203.0.113.10:10  10.15.1.10:10  203.0.113.50:10  203.0.113.50:10  30s
icmp   203.0.113.10:11  10.15.1.10:11  203.0.113.50:11  203.0.113.50:11  30s
icmp   203.0.113.10:12  10.15.1.10:12  203.0.113.50:12  203.0.113.50:12  30s
```

## If a check fails

- If neither ping works, check the inside and outside markings on EDGE.
- If the public address fails, check the order of the two addresses in the mapping and the server's default gateway.

## Go further

- Change the mapping to 203.0.113.11 and check which address PARTNER can now reach.
- Continue with interface overload to see how dynamic per-flow translations share an address. Dynamic NAT pools are unavailable.
