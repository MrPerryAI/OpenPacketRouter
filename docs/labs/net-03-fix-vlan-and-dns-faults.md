# Find a VLAN mismatch, a trunk fault and a wrong DNS server

**Course:** NET, Computer Networking task list. **Topic:** Troubleshooting. **Time:** about 40 minutes.

Trace a connectivity fault through access ports, a trunk and the name server, and fix each fault with evidence from show commands.

Task list:

- Implement network troubleshooting methodologies.
- Troubleshoot common wired and wireless connectivity issues and select an appropriate solution to include physical and logical issues.
- Explain the advanced features of a switch, such as PoE, spanning tree, VLAN, trunking, port mirroring, port authentication.
- Utilize command line/graphical tools and interpret the output to verify functionality including, Traceroute, Ipconfig, Ifconfig, and Ping.

## The network

A print shop has a front-counter PC on SW1, and a design PC and a server on SW2. The two switches are joined by a trunk. All three devices belong to VLAN 10. After a switch replacement, the counter PC can reach nothing, and the design PC cannot reach the server either.

| Device | Model | Role |
|---|---|---|
| SW1 | S8 | Counter switch |
| SW2 | S8 | Design switch |
| COUNTER | PC | Front-counter PC |
| DESIGN | PC | Design PC |
| SRV | SERVER | Print server and DNS |

Cables:

- SW1:GigabitEthernet0/1 to SW2:GigabitEthernet0/1
- COUNTER:FastEthernet0 to SW1:FastEthernet0/1
- DESIGN:FastEthernet0 to SW2:FastEthernet0/1
- SRV:GigabitEthernet0 to SW2:FastEthernet0/2

Addressing plan:

| Device | Port | VLAN | IPv4 address | DNS server |
|---|---|---|---|---|
| COUNTER | Fa0 | 10 | 10.61.10.11/24 | 10.61.10.53 |
| DESIGN | Fa0 | 10 | 10.61.10.12/24 | 10.61.10.53 |
| SRV | Gi0 | 10 | 10.61.10.53/24 |  |
| SW1 to SW2 | Gi0/1 on both | trunk carrying VLAN 10 |  |  |

## Start

In Studio, choose **Find a VLAN mismatch, a trunk fault and a wrong DNS server** in the Lab list, or open `examples/net-03-fix-vlan-and-dns-faults/net-03-fix-vlan-and-dns-faults.opr` with Open project. Every device is cabled and configured, but the network has faults you must find.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-03-fix-vlan-and-dns-faults/spec.json DEVICE
```

## Tasks

1. **Test from the counter PC.** From COUNTER ping DESIGN (10.61.10.12) and SRV (10.61.10.53). Both fail. A VLAN is a separate broadcast domain, so the fault is in the switches, not in the addresses. The two PCs and the server share one subnet, so there is no router or gateway to check.
2. **Check where each device sits.** On SW2 run `show vlan brief`. Find the VLAN of each port that has a device. Compare each with the plan.
3. **Check the trunk.** On both switches run `show interfaces trunk`. A trunk carries only the VLANs on its allowed list. Compare the allowed list at each end with the VLAN the devices use.
4. **Fix the switches.** Put the access port in the right VLAN and let the trunk carry VLAN 10 on SW1. Ping DESIGN and SRV from COUNTER.
5. **Check names.** From COUNTER run `nslookup printer.shop.test`. If it fails while ping to SRV works, the problem is the name server address, not the network. Compare `ipconfig /all` on COUNTER with the plan and correct the setting.

## Check your work

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
SW2> enable
SW2> show vlan brief
```

You should see: VLAN 10 includes Fa0/1, the port of DESIGN.

```text
VLAN  Name                Status  Access ports
1     default             active  Fa0/3, Fa0/4, Fa0/5, Fa0/6, Fa0/7, Fa0/8
10    VLAN0010            active  Fa0/1, Fa0/2
20    VLAN0020            active  -
1002  fddi-default        active  -
1003  token-ring-default  active  -
1004  fddinet-default     active  -
1005  trnet-default       active  -

Trunk  Allowed VLANs  Native
Gi0/1  10             1
```

```console
SW1> enable
SW1> show interfaces trunk
```

You should see: The trunk on SW1 allows VLAN 10.

```text
Port   Mode  Encapsulation  Status    Native vlan
Gi0/1  on    802.1q         trunking  1

Port   Vlans allowed on trunk
Gi0/1  10

Port   Vlans allowed and active in the VLAN database
Gi0/1  1,10

Port   Vlans in spanning tree forwarding state
Gi0/1  1,10
```

```console
COUNTER> enable
COUNTER> ping 10.61.10.12
```

You should see: COUNTER reaches DESIGN across the trunk.

```console
COUNTER> ping 10.61.10.53
```

You should see: COUNTER reaches the server.

```console
DESIGN> enable
DESIGN> ping 10.61.10.53
```

You should see: DESIGN reaches the server.

```console
COUNTER> nslookup printer.shop.test
```

You should see: The name resolves through the correct DNS server.

```text
Server:  10.61.10.53
Name:    printer.shop.test
Address: 10.61.10.53
```

## If a check fails

- If DESIGN still cannot reach the server, check the SW2 port of the server (Fa0/2) with show vlan brief.
- If the ping works but the name does not resolve, run `ipconfig /all` and read the DNS server line.

## The fixes

The faults and the fix for every device are in [answer.cfg](../../examples/net-03-fix-vlan-and-dns-faults/answer.cfg). Compare it with what you typed using `show running-config`.

## Go further

- Move the server's port to VLAN 20 and predict which pings fail before you run them.
