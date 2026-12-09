# Set per-VLAN roots and protect switch ports

**Course:** SRWE, Switching, Routing and Wireless Essentials. **Topic:** Spanning tree and EtherChannel. **Time:** about 30 minutes.

Keep each VLAN's root on its assigned switch and verify how root guard handles a superior BPDU.

Task list:

- Explain the advanced features of a switch, such as PoE, spanning tree, VLAN, trunking, port mirroring, port authentication.
- Evaluate issues that affect device security, such as physical security and network access.

## The network

A campus has an EAST and a WEST distribution switch joined by a trunk, with a lab PC cabled to each. A tenant switch is cabled to EAST. The campus must retain control of the spanning-tree root even if the tenant advertises a lower priority.

| Device | Model | Role |
|---|---|---|
| EAST | S8 | East distribution |
| WEST | S8 | West distribution |
| TENANT | S8 | Tenant switch |
| LAB1 | PC | East lab PC |
| LAB2 | PC | West lab PC |

Cables:

- EAST:GigabitEthernet0/1 to WEST:GigabitEthernet0/1
- EAST:FastEthernet0/8 to TENANT:FastEthernet0/8
- LAB1:FastEthernet0 to EAST:FastEthernet0/1
- LAB2:FastEthernet0 to WEST:FastEthernet0/1

Addressing plan:

| PC | Address | VLAN |
|---|---|---|
| LAB1 | 10.27.70.11/24 | 70 |
| LAB2 | 10.27.70.12/24 | 70 |

## Start

In Studio, choose **Set per-VLAN roots and protect switch ports** in the Lab list, or open `examples/srwe-07-rapid-pvst/srwe-07-rapid-pvst.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/srwe-07-rapid-pvst/spec.json DEVICE
```

## Tasks

1. **Carry both VLANs across campus.** Create VLANs 70 and 80 on EAST and WEST. Set Gi0/1 on both switches to trunk and allow VLANs 70 and 80. Enable rapid-pvst on all three switches.
2. **Choose the campus roots.** Set priority 4096 for VLAN 70 on EAST and VLAN 80 on WEST. Leave the other VLAN's priority at its default on each switch.
3. **Protect the PC ports.** Set Fa0/1 on EAST and WEST to access VLAN 70. Enable PortFast and BPDU guard on both PC ports. Address the PCs from the plan with no default gateway.
4. **Test root guard.** Set Fa0/8 on EAST and TENANT to access VLAN 70. Enable root guard on EAST Fa0/8, then give TENANT VLAN 70 priority 0. Check that EAST blocks its tenant-facing port for VLAN 70 and that the PCs can still communicate.

## Check your work

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
EAST> enable
EAST> show spanning-tree vlan 70 detail
```

You should see: EAST is the VLAN 70 root and its tenant port is held by root guard.

```text
VLAN0070
  Protocol: Rapid PVST+ (802.1w state machines, one tree per VLAN)
  Root ID    priority 4166, address 0200.0000.0001  (this switch is the root)
             hello 2 s, max age 20 s, forward delay 15 s
  Bridge ID  priority 4166 (priority 4096 + VLAN 70), address 0200.0000.0001

Interface  Role  Sts  Cost   Prio.Nbr  Type
Fa0/1      Desg  FWD  20000  128.1     P2p Edge
Fa0/8      Altn  BLK  20000  128.8     P2p
Gi0/1      Desg  FWD  20000  128.9     P2p

  Port Fa0/1 of VLAN0070 is designated forwarding
    Port path cost 20000, port priority 128, port number 1
    Designated root has priority 4166, address 0200.0000.0001
...
```

```console
WEST> enable
WEST> show spanning-tree vlan 80
```

You should see: WEST is the VLAN 80 root.

```text
VLAN0080
  Protocol: Rapid PVST+ (802.1w state machines, one tree per VLAN)
  Root ID    priority 4176, address 0200.0000.000b  (this switch is the root)
             hello 2 s, max age 20 s, forward delay 15 s
  Bridge ID  priority 4176 (priority 4096 + VLAN 80), address 0200.0000.000b

Interface  Role  Sts  Cost   Prio.Nbr  Type
Gi0/1      Desg  FWD  20000  128.9     P2p
```

```console
EAST> show running-config
```

You should see: The PC port has PortFast and BPDU guard, and the tenant port has root guard.

```console
LAB1> enable
LAB1> ping 10.27.70.12
```

You should see: VLAN 70 still connects the two lab PCs.

## If a check fails

- If the wrong switch becomes root for VLAN 70, check the priority and root guard on EAST and the access VLAN at each end of the tenant link.

## The finished configuration

The answer for every device is in [answer.cfg](../../examples/srwe-07-rapid-pvst/answer.cfg). Compare it with what you typed using `show running-config`.

## Go further

- Raise TENANT's VLAN 70 priority to 32768 and check that EAST's tenant-facing port returns to forwarding.
