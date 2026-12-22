# Compare a hub with a switch

**Course:** NET, Computer Networking task list. **Topic:** Hubs and switches. **Time:** about 25 minutes.

Explain why a PC on a hub can capture other people's traffic and why a shared cable has collisions.

Task list:

- Categorize common LAN technology types and ethernet properties, e.g., CSMA/CD, broadcast, collision, bonding, speed, distance.
- Install, configure, and differentiate between common network connectivity devices, including IoT and industrial devices.
- Identify common physical network topologies.

## The network

Three PCs are cabled to an old hub. PC1 and PC2 are talking. The third PC, WATCH, only listens.

| Device | Model | Role |
|---|---|---|
| HUB1 | HUB | Hub |
| PC1 | PC | Sender |
| PC2 | PC | Second sender |
| WATCH | PC | Listener |

Cables:

- PC1:FastEthernet0 to HUB1:Ethernet0/1
- PC2:FastEthernet0 to HUB1:Ethernet0/2
- WATCH:FastEthernet0 to HUB1:Ethernet0/3

## Start

In Studio, choose **Compare a hub with a switch** in the Lab list, or open `examples/net-16-hub-and-switch/net-16-hub-and-switch.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-16-hub-and-switch/spec.json DEVICE
```

## Tasks

1. **Address the PCs.** Give PC1, PC2 and WATCH the addresses 192.0.2.1, .2 and .3 with a /24 mask. The hub has nothing to set up.
2. **Listen on the hub.** In Simulation, ping PC2 from PC1 and step through the frames. Each one reaches WATCH too. Click a frame to see why, then run `show interfaces` on WATCH and note how many frames it received.
3. **Send at the same time.** In Simulation, send a ping from PC1 to WATCH and another from PC2 to WATCH before you step forward. The two frames collide, and each PC waits and sends again. Run `show interfaces` on PC1 and find the collisions and the duplex.
4. **Use a switch instead.** Delete HUB1. Add an S8 switch and cable PC1 to Fa0/1, PC2 to Fa0/2 and WATCH to Fa0/3. Give the new switch a few seconds to start. Ping PC2 from PC1 again: only broadcasts reach WATCH.
5. **Compare.** Run `clear counters` on PC1, then send the two pings at the same time again. `show interfaces` on PC1 no longer mentions half duplex or collisions. Say what changed for WATCH and why.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
PC1> enable
PC1> ping 192.0.2.2
```

You should see: 192.0.2.2 answers.

```console
WATCH> enable
WATCH> show interfaces
```

You should see: WATCH received the whole conversation between PC1 and PC2, though none of it was meant for it.

```text
FastEthernet0 is up
  Speed auto, duplex auto, link rate 10 Mb/s
  Running at half duplex
  0 collisions, 0 late collisions, 0 CRC errors, 0 runts
  MAC address 02:00:00:00:00:03
  Frames on the cable: 0 sent, 10 received
  IPv4 address 192.0.2.3/24
```

In Simulation, send these pings before you step forward, so they start at the same time: PC1 to 192.0.2.3, PC2 to 192.0.2.3.

```console
PC1> show interfaces
```

You should see: PC1 runs at half duplex and has counted at least one collision.

```text
FastEthernet0 is up
  Speed auto, duplex auto, link rate 10 Mb/s
  Running at half duplex
  1 collisions, 0 late collisions, 0 CRC errors, 0 runts
  MAC address 02:00:00:00:00:01
  Frames on the cable: 8 sent, 11 received
  IPv4 address 192.0.2.1/24
```
