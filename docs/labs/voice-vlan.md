# Voice VLAN: an IP phone with a PC behind it

**What it shows:** Offices put a desk phone and a PC on one wall socket. The phone has a second port for the PC. The switch port carries two VLANs: the PC's data VLAN (untagged) and a separate voice VLAN (tagged, used only by the phone). The switch tells the phone which voice VLAN to use with CDP, so nobody types it into the phone. The phone learns its voice VLAN and address and passes the PC's traffic through. This lab has no call manager, so no calls are made; see [Set up IP phones and make a call](net-19-ip-phones.md).

**The network:**

```text
PC1 (eth0) --- Fa1 [ PHONE1 ] Fa0 --- p1 [ SW1 ] p2 (trunk 10,20) --- eth0 (R1: eth0.10 and eth0.20)
```

`SW1` `p1`: `switchport access vlan 10` and `switchport voice vlan 20`. R1 has one DHCP pool per VLAN (10.0.10.0/24 for data, 10.0.20.0/24 for voice).

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

```console
SW1> enable
SW1# show cdp neighbors
SW1# show interfaces switchport p1
SW1# show vlan brief
PHONE1> enable
PHONE1# show phone
```

- `show cdp neighbors` on SW1 lists PHONE1 with capabilities `H P` (host, phone): the phone sends CDP too.
- On PHONE1, `show phone` says the phone's state, the **voice VLAN** it learned (20), its address (from the voice pool) and which switch port it hears.
- `show interfaces switchport p1` on SW1 shows the access VLAN (10) and the voice VLAN (20).
- On a router or switch next to SW1, `show cdp neighbors detail` has a `Voice VLAN:` line for a port that has one.

## What to expect

- The phone learns VLAN 20 about one second after start, then gets `10.0.20.100` by DHCP in that VLAN. Its frames on the cable to the switch are tagged 20. Before it has heard a voice VLAN it is untagged; if no voice VLAN comes within 5 s it asks for an address untagged.
- The PC behind the phone is untagged: it is in VLAN 10 and gets `10.0.10.100`. It reaches R1 through the phone, which only passes its frames.
- The PC and the phone are in different VLANs: they reach each other only through the router.

## Change something

- Remove the voice VLAN (`no switchport voice vlan` on `p1`): after the next CDP frame the phone drops its voice address and moves to the untagged data VLAN.
- Turn CDP off on SW1 (`no cdp run`): the phone never hears a voice VLAN and, after 5 s, asks for an address untagged in VLAN 10. The switch also forwards CDP like any multicast now instead of consuming it.
- Make `p2` carry only VLAN 10 (`switchport trunk allowed vlan 10`): the phone still learns VLAN 20 but its DHCP request never reaches the router.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/voice-vlan/spec.json examples/voice-vlan/actions.json --text
```

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs examples/voice-vlan/spec.json DEVICE
```
