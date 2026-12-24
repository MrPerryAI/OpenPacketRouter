# Protect a PLC from the office network

**Course:** NET, Computer Networking task list. **Topic:** IoT and industrial devices. **Time:** about 30 minutes.

Let the operator panel run the PLC while the office network cannot reach it.

Task list:

- Install, configure, and differentiate between common network connectivity devices, including IoT and industrial devices.
- Configure network access security, such as access control lists, filtering, and VPN tunneling and encryption.

## The network

The PLC PLC1 runs a small conveyor and is operated from the panel HMI1. The plant and the office have their own VLANs, joined by the router R1. An inspection found two problems: the panel shows no values, and office computers can reach the PLC. Modbus, the protocol the PLC speaks, has no sign-in, so whoever can reach it can change its outputs. Office PCs must still reach the file server FILES.

| Device | Model | Role |
|---|---|---|
| R1 | R2 | Router between office and plant |
| SW1 | S8 | Switch for both VLANs |
| PLC1 | IOT-PLC | Conveyor controller |
| HMI1 | IOT-HMI | Operator panel |
| OFFICE | PC | Office PC |
| FILES | SERVER | Office file server |

Cables:

- R1:GigabitEthernet0/0 to SW1:GigabitEthernet0/1
- PLC1:FastEthernet0 to SW1:FastEthernet0/1
- HMI1:FastEthernet0 to SW1:FastEthernet0/2
- OFFICE:FastEthernet0 to SW1:FastEthernet0/3
- FILES:GigabitEthernet0 to SW1:FastEthernet0/4

Addressing plan:

| VLAN | Use | SW1 ports | Gateway on R1 | Addresses |
|---|---|---|---|---|
| 10 | OFFICE | Fa0/3, Fa0/4 | Gi0/0.10, 10.25.10.1/24 | OFFICE 10.25.10.21, FILES 10.25.10.10 |
| 20 | PLANT | Fa0/1, Fa0/2 | Gi0/0.20, 10.25.20.1/24 | PLC1 10.25.20.10, HMI1 10.25.20.11 |

## Start

In Studio, choose **Protect a PLC from the office network** in the Lab list, or open `examples/net-25-plant-network/net-25-plant-network.opr` with Open project. Every device is cabled and configured, but the network has faults you must find.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-25-plant-network/spec.json DEVICE
```

## Tasks

1. **See the problem.** From OFFICE, read the PLC's outputs with `modbus read 10.25.20.10 coils 0 4`. No password is asked for. Then look at HMI1's values.
2. **Repair the operator panel.** Find why HMI1 cannot read the PLC and correct it.
   Hint: `show device` on HMI1 says which address it asks.
3. **Close the path from the office.** On R1 use an access list so that the office VLAN cannot reach the plant VLAN, while other office traffic is still forwarded.
4. **Verify.** Check that the panel reads the PLC, that OFFICE can no longer reach it, and that OFFICE still reaches FILES.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
HMI1> enable
HMI1> show device
```

You should see: The panel reads the PLC's values.

```text
Operator panel
PLC: 10.25.20.10
Inputs: 0=off  1=off  2=off  3=off
Outputs: 0=off  1=off  2=off  3=off
Registers: 0=0  1=0  2=0  3=0
```

```console
OFFICE> enable
OFFICE> modbus read 10.25.20.10 coils 0 4
```

You should see: The office PC gets no values from the PLC.

```text
Modbus 10.25.20.10: the device cannot be reached
```

```console
OFFICE> ping 10.25.20.10
```

You should see: The office cannot reach the PLC.

```console
R1> enable
R1> show access-lists
```

You should see: The list stops office traffic to the plant and lets the rest through.

```text
Extended access list TO-PLANT (applied in on GigabitEthernet0/0.10)
  10  deny ip 10.25.10.0 0.0.0.255 10.25.20.0 0.0.0.255 (5 matches)
  20  permit ip any any
  (implicit deny: anything else is dropped)
```

## If a check fails

- If the panel still shows nothing after the address is right, check that the access list does not stop traffic inside the plant VLAN.
- If OFFICE still reads the PLC, check which interface and direction the access list is applied to.
- If OFFICE cannot reach anything, the list is missing its permit line.

## Go further

- An engineer's PC in the office needs to reach the PLC, and no other office PC may. What line would you add, and where in the list?
- Why is a separate VLAN alone not enough when a router joins the two?
