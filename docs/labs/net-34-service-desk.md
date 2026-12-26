# Pick the right device for two service tickets

**Course:** NET, Computer Networking task list. **Topic:** Specialized devices. **Time:** about 35 minutes.

Keep the two VLANs separate. Let both desks use one booking address and see both page labels in turn.

Task list:

- Identify the functions of specialized network devices, such as multilayer switch, content switch, IDS/IPS, load balancer, multifunction network devices, DNS server, bandwidth shaper, proxy server, CSU/DSU.

## The network

LOCAL can open both booking pages by number. DESK cannot open either. Even LOCAL gets no page at the advertised address. The team suggests a filtering proxy, a multilayer switch or a load balancer. For each ticket, write down what must happen to a packet and rule out one suggestion before changing anything.

| Device | Model | Role |
|---|---|---|
| HALL | L3-24 | Switch with routing support |
| DESK | PC | Front counter |
| LOCAL | PC | Back counter |
| ENTRY | SERVER | Advertised booking address |
| RED | SERVER | Booking copy |
| GOLD | SERVER | Booking copy |

Cables:

- DESK:FastEthernet0 to HALL:GigabitEthernet1/0/1
- LOCAL:FastEthernet0 to HALL:GigabitEthernet1/0/2
- ENTRY:GigabitEthernet0 to HALL:GigabitEthernet1/0/3
- RED:GigabitEthernet0 to HALL:GigabitEthernet1/0/4
- GOLD:GigabitEthernet0 to HALL:GigabitEthernet1/0/5

Addressing plan:

| Device | Address | VLAN | Gateway |
|---|---|---|---|
| DESK | 10.34.10.8/24 | 10 | 10.34.10.1 |
| LOCAL | 10.34.20.8/24 | 20 | 10.34.20.1 |
| ENTRY | 10.34.20.10/24 | 20 | 10.34.20.1 |
| RED | 10.34.20.11/24 | 20 | 10.34.20.1 |
| GOLD | 10.34.20.12/24 | 20 | 10.34.20.1 |

## Start

In Studio, choose **Pick the right device for two service tickets** in the Lab list, or open `examples/net-34-service-desk/net-34-service-desk.opr` with Open project. Every device is cabled and configured, but the network has faults you must find.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-34-service-desk/spec.json DEVICE
```

## Tasks

1. **Restore the front counter.** Wait 40 seconds. Try `ping 10.34.20.11` from each desk. On HALL read `show vlan brief` and `show ip interface brief`. Compare the ports and gateway addresses with the plan. Choose which device can forward packets between the two networks. Bring both gateways into service there and enable forwarding. Keep all port assignments. Repeat the pings. Both desks should get replies.
   Hint: A port can belong to the right VLAN even when that VLAN has no gateway. Use ? in configuration mode to explore interface and ip commands.
2. **Restore the shared address.** From LOCAL try `browse 10.34.20.11`, `browse 10.34.20.12` and `browse 10.34.20.10`. Record the label or failure each time. Decide which machine should accept requests and pass each one to a working copy. Use configuration help (?) to find the service and add both copies. Leave the pages and client settings alone.
   Hint: Start with the destination address printed on the tickets. Look for a command that groups servers.
3. **Test the whole trip.** From DESK run `browse 10.34.20.10` four times. Record the four labels in order. Either can come first. Expect four successful pages with alternating labels. Explain why a ping alone would miss a missing copy. Draw the path to each copy and mark where the two decisions happen.
   Hint: If only one label appears, compare the two direct page tests with the list of servers at the shared address.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

Wait 40 seconds (`wait 40` in a terminal).

```console
DESK> enable
DESK> ping 10.34.20.11
```

You should see: 10.34.20.11 answers.

```console
DESK> browse 10.34.20.10
```

You should see: One copy answers. Compare the label with the other reply.

```text
HTTP 200
RED
```

```console
DESK> browse 10.34.20.10
```

You should see: One copy answers. Compare the label with the other reply.

```text
HTTP 200
GOLD
```

## If a check fails

- If LOCAL works and DESK fails, trace the reply back across the VLAN boundary.
- If the labels start in the opposite order, check whether someone else made a request first.

## Go further

- Which device would you choose if the next ticket asked you to block one web name? Explain what information it would need.
