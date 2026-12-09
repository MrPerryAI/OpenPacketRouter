# Bundle two links with LACP

**Course:** SRWE, Switching, Routing and Wireless Essentials. **Topic:** Spanning tree and EtherChannel. **Time:** about 20 minutes.

Connect two switches with one logical link built from two physical links.

Task list:

- Explain the advanced features of a switch, such as PoE, spanning tree, VLAN, trunking, port mirroring, port authentication.
- Categorize common LAN technology types and ethernet properties, e.g., CSMA/CD, broadcast, collision, bonding, speed, distance.

## The network

A warehouse has one switch at receiving and another at packing. Two cables join the switches, and one PC is cabled to each switch. The warehouse wants the uplink to keep carrying traffic if one member link fails.

| Device | Model | Role |
|---|---|---|
| RECV | S8 | Receiving switch |
| PACK | S8 | Packing switch |
| DOCK | PC | Receiving PC |
| LABEL | PC | Packing PC |

Cables:

- RECV:FastEthernet0/7 to PACK:FastEthernet0/7
- RECV:FastEthernet0/8 to PACK:FastEthernet0/8
- DOCK:FastEthernet0 to RECV:FastEthernet0/1
- LABEL:FastEthernet0 to PACK:FastEthernet0/1

Addressing plan:

| PC | Interface | Address |
|---|---|---|
| DOCK | Fa0 | 10.28.1.11/24 |
| LABEL | Fa0 | 10.28.1.12/24 |

## Start

In Studio, choose **Bundle two links with LACP** in the Lab list, or open `examples/srwe-08-etherchannel/srwe-08-etherchannel.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/srwe-08-etherchannel/spec.json DEVICE
```

## Tasks

1. **Group the uplinks.** On both switches, add Fa0/7 and Fa0/8 to channel group 1 in LACP active mode before sending any test traffic.
2. **Check the bundle.** Run `show etherchannel summary` at both ends and identify Port-channel 1 and its two member interfaces.
3. **Test the data path.** Address both PCs from the plan with no default gateway and ping LABEL from DOCK.

## Check your work

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
RECV> enable
RECV> show etherchannel summary
```

You should see: Port-channel 1 is up at Layer 2 and both links are bundled.

```text
Flags (port-channel): S Layer 2, U in use, D down
Flags (member): P bundled, w waiting to be bundled, s suspended (link up, not bundled, carries nothing), D down
Port-channels in use: 1 of 1

Group  Port-channel  Protocol  Mode    Rate  Ports
1      Po1(SU)       LACP      active  slow  Fa0/7(P) Fa0/8(P)
```

```console
PACK> enable
PACK> show etherchannel summary
```

You should see: Packing also has two bundled links in Port-channel 1.

```text
Flags (port-channel): S Layer 2, U in use, D down
Flags (member): P bundled, w waiting to be bundled, s suspended (link up, not bundled, carries nothing), D down
Port-channels in use: 1 of 1

Group  Port-channel  Protocol  Mode    Rate  Ports
1      Po1(SU)       LACP      active  slow  Fa0/7(P) Fa0/8(P)
```

```console
DOCK> enable
DOCK> ping 10.28.1.12
```

You should see: The receiving PC reaches the packing PC through the bundle.

## If a check fails

- If a port is missing from the bundle, check the channel group and LACP mode at both ends of that cable.

## The finished configuration

The answer for every device is in [answer.cfg](../../examples/srwe-08-etherchannel/answer.cfg). Compare it with what you typed using `show running-config`.

## Go further

- On RECV, select interface Po1 and set the LACP rate to fast. Confirm the rate and both bundled ports in the summary.
