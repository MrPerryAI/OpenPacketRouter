# Separate access ports into VLANs

**Course:** SRWE, Switching, Routing and Wireless Essentials. **Topic:** VLANs and trunks. **Time:** about 20 minutes.

Extend one VLAN across two switches with an access link and keep a second VLAN separate.

Task list:

- Explain the advanced features of a switch, such as PoE, spanning tree, VLAN, trunking, port mirroring, port authentication.
- Configure a PoE switch and VLANs.

## The network

A print shop has two production PCs and one office PC. A switch at each end of the shop connects to the other over one cable. CUT and OFFICE connect to WEST, and PRESS connects to EAST.

| Device | Model | Role |
|---|---|---|
| WEST | S8 | West switch |
| EAST | S8 | East switch |
| CUT | PC | Production PC |
| PRESS | PC | Production PC |
| OFFICE | PC | Office PC |

Cables:

- WEST:FastEthernet0/8 to EAST:FastEthernet0/8
- CUT:FastEthernet0 to WEST:FastEthernet0/1
- PRESS:FastEthernet0 to EAST:FastEthernet0/1
- OFFICE:FastEthernet0 to WEST:FastEthernet0/2

Addressing plan:

| PC | Address | VLAN |
|---|---|---|
| CUT | 10.22.0.11/24 | 20 |
| PRESS | 10.22.0.12/24 | 20 |
| OFFICE | 10.22.0.21/24 | 30 |

## Start

In Studio, choose **Separate access ports into VLANs** in the Lab list, or open `examples/srwe-02-vlans/srwe-02-vlans.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/srwe-02-vlans/spec.json DEVICE
```

## Tasks

1. **Create the VLANs.** On both switches, create VLAN 20 named Production and VLAN 30 named Office.
2. **Set access port membership.** On both switches, put Fa0/1 and Fa0/8 in access VLAN 20. Put WEST Fa0/2 in access VLAN 30.
3. **Test the two groups.** Address each PC's Fa0 from the plan and leave gateways unset. For this test all PCs use the same IP prefix, so each attempts local delivery. Ping PRESS and OFFICE from CUT. To connect the two VLANs later, give them separate subnets and route between them.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
WEST> enable
WEST> show vlan brief
```

You should see: Production has Fa0/1 and Fa0/8, and Office has Fa0/2.

```text
VLAN  Name                Status  Access ports
1     default             active  Fa0/3, Fa0/4, Fa0/5, Fa0/6, Fa0/7, Gi0/1
20    Production          active  Fa0/1, Fa0/8
30    Office              active  Fa0/2
1002  fddi-default        active  -
1003  token-ring-default  active  -
1004  fddinet-default     active  -
1005  trnet-default       active  -
```

```console
EAST> enable
EAST> show vlan brief
```

You should see: Production has Fa0/1 and Fa0/8, and Office is present.

```text
VLAN  Name                Status  Access ports
1     default             active  Fa0/2, Fa0/3, Fa0/4, Fa0/5, Fa0/6, Fa0/7
                                  Gi0/1
20    Production          active  Fa0/1, Fa0/8
30    Office              active  -
1002  fddi-default        active  -
1003  token-ring-default  active  -
1004  fddinet-default     active  -
1005  trnet-default       active  -
```

```console
CUT> enable
CUT> ping 10.22.0.12
```

You should see: The two production PCs can reach each other.

```console
CUT> ping 10.22.0.21
```

You should see: The office PC is isolated in VLAN 30.

## If a check fails

- If the production ping fails, check Fa0/8 at both ends and both production PC ports for VLAN 20.

## Go further

- Temporarily move OFFICE to VLAN 20, repeat the ping, then return the port to VLAN 30.
