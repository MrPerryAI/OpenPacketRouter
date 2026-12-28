# Bundle two links with LACP

**Course:** SRWE, Switching, Routing and Wireless Essentials. **Topic:** Spanning tree and EtherChannel. **Time:** about 30 minutes.

Connect two switches with one logical trunk built from two physical links.

Task list:

- Explain the advanced features of a switch, such as PoE, spanning tree, VLAN, trunking, port mirroring, port authentication.
- Categorize common LAN technology types and ethernet properties, e.g., CSMA/CD, broadcast, collision, bonding, speed, distance.

## The network

A warehouse has one switch at receiving and another at packing. Two cables join the switches. Each switch has an office PC in VLAN 10 and a scanner PC in VLAN 20. The warehouse wants both VLANs to cross the uplink, and to keep working if one cable fails.

| Device | Model | Role |
|---|---|---|
| RECV | S8 | Receiving switch |
| PACK | S8 | Packing switch |
| DOCK | PC | Receiving office PC |
| SCAN | PC | Receiving scanner PC |
| LABEL | PC | Packing office PC |
| SCALE | PC | Packing scanner PC |

Cables:

- RECV:FastEthernet0/7 to PACK:FastEthernet0/7
- RECV:FastEthernet0/8 to PACK:FastEthernet0/8
- DOCK:FastEthernet0 to RECV:FastEthernet0/1
- SCAN:FastEthernet0 to RECV:FastEthernet0/2
- LABEL:FastEthernet0 to PACK:FastEthernet0/1
- SCALE:FastEthernet0 to PACK:FastEthernet0/2

Addressing plan:

| PC | Switch port | VLAN | Address |
|---|---|---|---|
| DOCK | RECV Fa0/1 | 10 | 10.28.10.11/24 |
| LABEL | PACK Fa0/1 | 10 | 10.28.10.12/24 |
| SCAN | RECV Fa0/2 | 20 | 10.28.20.11/24 |
| SCALE | PACK Fa0/2 | 20 | 10.28.20.12/24 |

## Start

In Studio, choose **Bundle two links with LACP** in the Lab list. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/srwe-08-etherchannel/spec.json DEVICE
```

## Tasks

1. **Put the PC ports in their VLANs.** On both switches, create VLANs 10 and 20 and make Fa0/1 and Fa0/2 access ports as the plan shows.
2. **Group the uplinks.** On both switches, add Fa0/7 and Fa0/8 to channel group 1 in LACP active mode.
3. **Make the bundle a trunk.** On both switches, configure `interface port-channel 1` as a trunk that allows VLANs 10 and 20. The member ports take the same settings.
4. **Test the data path.** Address the four PCs from the plan with no default gateway, then ping across the switches in each VLAN.
5. **Fail a cable.** Unplug the cable on Fa0/7 and ping again. Plug it back in when you are done.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

At the RECV console:

```console
Switch> enable
Switch# show etherchannel summary
```

You should see: Port-channel 1 is up at Layer 2 and both links are bundled.

```text
Flags (port-channel): S Layer 2, U in use, D down
Flags (member): P bundled, w waiting to be bundled, s suspended (link up, not bundled, carries nothing), D down
Port-channels in use: 1 of 1

Group  Port-channel  Protocol  Mode    Rate  Ports
1      Po1(SU)       LACP      active  slow  Fa0/7(P) Fa0/8(P)
```

At the PACK console:

```console
Switch> enable
Switch# show etherchannel summary
```

You should see: Packing also has two bundled links in Port-channel 1.

```text
Flags (port-channel): S Layer 2, U in use, D down
Flags (member): P bundled, w waiting to be bundled, s suspended (link up, not bundled, carries nothing), D down
Port-channels in use: 1 of 1

Group  Port-channel  Protocol  Mode    Rate  Ports
1      Po1(SU)       LACP      active  slow  Fa0/7(P) Fa0/8(P)
```

At the RECV console:

```console
Switch# show interfaces trunk
```

You should see: Port-channel 1 is a trunk that carries VLANs 10 and 20. The member ports are not listed on their own.

```text
Port  Mode  Encapsulation  Status    Native vlan
Po1   on    802.1q         trunking  1

Port  Vlans allowed on trunk
Po1   10,20

Port  Vlans allowed and active in the VLAN database
Po1   10,20

Port  Vlans in spanning tree forwarding state
Po1   10,20
```

```console
DOCK> enable
DOCK# ping 10.28.10.12
```

You should see: The receiving office PC reaches the packing office PC in VLAN 10.

```console
SCAN> enable
SCAN# ping 10.28.20.12
```

You should see: The receiving scanner PC reaches the packing scanner PC in VLAN 20.

Unplug the cable from RECV FastEthernet0/7. In Studio, double-click RECV, open **Physical**, select the port and choose **Unplug cable**.

At the RECV console:

```console
Switch# show etherchannel summary
```

You should see: Fa0/7 is down and Port-channel 1 stays in use on Fa0/8.

```text
Flags (port-channel): S Layer 2, U in use, D down
Flags (member): P bundled, w waiting to be bundled, s suspended (link up, not bundled, carries nothing), D down
Port-channels in use: 1 of 1

Group  Port-channel  Protocol  Mode    Rate  Ports
1      Po1(SU)       LACP      active  slow  Fa0/7(D) Fa0/8(P)
```

```console
DOCK# ping 10.28.10.12
```

You should see: With one cable unplugged, VLAN 10 still crosses the bundle.

```console
SCAN# ping 10.28.20.12
```

You should see: VLAN 20 still crosses it too.

## If a check fails

- If a port is missing from the bundle, check the channel group and LACP mode at both ends of that cable.
- A member shown with (s) is suspended: its VLAN settings differ from the port-channel's. Set them on `interface port-channel 1`, which copies them to the members.

## Go further

- Plug the cable back into Fa0/7 and watch it rejoin in `show etherchannel summary` on RECV.
- Change the native VLAN on Fa0/8 only, look at the summary, then repair it from `interface port-channel 1`.
- Try the other protocol, PAgP. On both switches, enter `no channel-group` under `interface range fa0/7-8`, then `channel-group 1 mode desirable` on RECV and `channel-group 1 mode auto` on PACK. After a few seconds `show etherchannel summary` shows PAgP with both ports marked (P), and `show pagp neighbor` names the other switch. Return both switches to `mode active` the same way before you check your work again.
