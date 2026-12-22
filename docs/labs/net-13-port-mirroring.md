# Watch a ping across a trunk

**Course:** NET, Computer Networking task list. **Topic:** Traffic capture. **Time:** about 20 minutes.

Identify the original echo request and reply and their copies in Simulation.

Task list:

- Explain the advanced features of a switch, such as PoE, spanning tree, VLAN, trunking, port mirroring, port authentication.
- Conduct network monitoring to identify performance and connectivity issues, such as packet sniffers, connectivity software, load testing, throughput testers, system logs, history logs, and event logs.
- Use network scanners, such as packet sniffers, intrusion detection software, Intrusion prevention software, and port scanners.

## The network

A technician at WATCH needs to observe traffic between EAST and WEST without interrupting either PC.

| Device | Model | Role |
|---|---|---|
| S1 | S24 | Capture switch |
| S2 | S24 | Remote switch |
| EAST | PC | Sender |
| WEST | PC | Responder |
| WATCH | PC | Monitoring PC |

Cables:

- EAST:FastEthernet0 to S1:FastEthernet0/1
- S1:GigabitEthernet0/1 to S2:GigabitEthernet0/1
- WEST:FastEthernet0 to S2:FastEthernet0/1
- WATCH:FastEthernet0 to S1:FastEthernet0/3

## Start

In Studio, choose **Watch a ping across a trunk** in the Lab list, or open `examples/net-13-port-mirroring/net-13-port-mirroring.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-13-port-mirroring/spec.json DEVICE
```

## Tasks

1. **Connect the switches.** Enable rapid PVST on both switches and make Gi0/1 a static trunk on each. Use VLAN 1. Give EAST, WEST and WATCH addresses 192.0.2.1, .2 and .3 with a /24 mask.
2. **Copy traffic.** On S1 set session 1 to copy both directions of Fa0/1 to Fa0/3. Check the ports with `show monitor`.
3. **Follow the copies.** After spanning tree converges, ping WEST from EAST in Simulation. Find the copies going to WATCH. Compare their destination MAC addresses with the originals. Try pinging EAST from WATCH and explain the result.
4. **Recognize a scan.** From EAST run `portscan 192.0.2.2 20-25`. Look for TCP probes to successive ports in the copies. How do these differ from a ping?

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
S1> enable
S1> show interfaces trunk
```

You should see: Gi0/1 carries VLAN 1.

```text
Port   Mode  Encapsulation  Status    Native vlan
Gi0/1  on    802.1q         trunking  1

Port   Vlans allowed on trunk
Gi0/1  1-4094

Port   Vlans allowed and active in the VLAN database
Gi0/1  1,1002-1005

Port   Vlans in spanning tree forwarding state
Gi0/1  1,1002-1005
```

```console
S2> enable
S2> show interfaces trunk
```

You should see: Gi0/1 carries VLAN 1.

```text
Port   Mode  Encapsulation  Status    Native vlan
Gi0/1  on    802.1q         trunking  1

Port   Vlans allowed on trunk
Gi0/1  1-4094

Port   Vlans allowed and active in the VLAN database
Gi0/1  1,1002-1005

Port   Vlans in spanning tree forwarding state
Gi0/1  1,1002-1005
```

```console
S1> show monitor
```

You should see: The session copies both directions to WATCH.

```text
Session  Destination      Sources
1        FastEthernet0/3  FastEthernet0/1(both)
```

```console
EAST> enable
EAST> ping 192.0.2.2
```

You should see: 192.0.2.2 answers.

```console
WATCH> enable
WATCH> ping 192.0.2.1
```

You should see: The monitor port discards frames from WATCH.
