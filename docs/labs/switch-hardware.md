# A real switch: 24 ports, most of them empty

**What it shows:** A switch is a box with a fixed set of ports, whether or not anything is plugged into them. SW1 is an **S24**: 24 Fast Ethernet ports (`FastEthernet0/1` to `FastEthernet0/24`, written `Fa0/1`...) and two Gigabit uplinks (`GigabitEthernet0/1` and `0/2`, written `Gi0/1`). Only three ports have a cable; the other 23 are **notconnect**. You will read the port table, use the short interface names, and configure many ports at once with `interface range`. The fixed front-panel ports are a teaching model.

**The network:** PC1 on `Fa0/1`, PC2 on `Fa0/2`, and the router R1 (an **R2**, with two Gigabit ports and two serial ports) on the uplink `Gi0/1`. All three use straight-through cables. The S24 and R2 sense the cable (auto-MDI/MDI-X), the PCs do not.

```text
PC1 (Fa0) ----- Fa0/1 [ SW1 S24 ] Gi0/1 ----- Gi0/1 (R1 R2)
PC2 (Fa0) ----- Fa0/2
```

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

Open the **Physical** tab on SW1 to see the link lights on its front panel.

On **SW1**:

```console
SW1> enable
SW1# show interfaces status
SW1# show spanning-tree
SW1# show vlan brief
SW1# show interfaces fa0/1
R1> enable
R1# show interfaces status
R1# show ip interface brief
```

- `show interfaces status`: one line per port. **connected** means a cable is plugged in and working, **notconnect** means no carrier (nothing plugged in, or a cable that cannot work: the reason is printed under the table). The columns say the VLAN (or `trunk`), the speed and the port type (`copper`, `fiber`, `serial`).
- `Gi0/1` on SW1 says `copper`. The S24's Gigabit ports are SFP cages (fiber), and the R2 has only copper ports, so this lab fits a copper module in the cage. On `Gi0/2` the type is `fiber`.
- On R1, `Gi0/0` is `notconnect`: it has an address but no cable, so it has no connected route either.

### Short names

Interface names can be abbreviated, in any case: `fa0/1`, `Fa0/1`, `f0/1`, `gi0/1`, `g0/1`, `s0/1/0`. Tables print the short form (`Fa0/1`), the full name is `FastEthernet0/1`.

```text
SW1# configure terminal
SW1(config)# interface fa0/3
SW1(config-if)# description printer
SW1(config-if)# exit
SW1(config)# interface g0/2
SW1(config-if)# end
```

### Many ports at once: `interface range`

```text
SW1# configure terminal
SW1(config)# interface range fa0/3 - 24
SW1(config-if-range)# description spare
SW1(config-if-range)# shutdown
SW1(config-if-range)# exit
SW1(config)# interface range fa0/10 - 12
SW1(config-if-range)# no shutdown
SW1(config-if-range)# switchport mode access
SW1(config-if-range)# switchport access vlan 20
SW1(config-if-range)# end
```

Then run `show interfaces status` on SW1 again: `Fa0/3` is `disabled` (shut down by you, which is not the same as `notconnect`), `Fa0/10` to `Fa0/12` are `notconnect` in VLAN 20. A range can list several groups: `interface range g0/1 - 2, fa0/5`. Every command in the range runs on every port, or on none of them if one is refused.

## What to expect

- PC1 reaches PC2 (and PC2 reaches R1) across the cabled ports. In **Simulation**, watch frames on the three connected ports: `Fa0/1`, `Fa0/2` and `Gi0/1`.
- On SW1, `show interfaces status` has 26 rows: 3 `connected`, 23 `notconnect`.
- Plug a PC into any empty port (in the Studio, with the cable tool) and the port's link light turns green.

## Change something

- Cable PC2 with a **crossover** cable: the S24 senses the cable, so it still works. Turn off cable sensing with `no mdix auto` in SW1’s configuration mode (here one command covers every port; on a Catalyst switch it is set on each interface) and the link goes `notconnect` with the reason. Now put a crossover between **PC1 and PC2** directly: PCs do not sense the cable, so that is the right one.
- Move the router to `Fa0/24`: a copper port needs no copper module.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/switch-hardware/spec.json examples/switch-hardware/actions.json --text
```

Linux has no equivalent fixed front panel to compare. The fixed ports are covered by `engine/test/models.test.js` and `cli/test/hardware.test.js`. The first action waits 35 s so spanning tree can open the ports. The last one prints the state of **all 26 ports**: the 23 empty ones are `disabled`, because spanning tree does not use a port with no carrier.

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs examples/switch-hardware/spec.json DEVICE
```
