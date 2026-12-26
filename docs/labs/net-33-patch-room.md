# Finish one run and repair two dark links

**Course:** NET, Computer Networking task list. **Topic:** Matching plugs and ports. **Time:** about 30 minutes.

Get replies from TEST at all three desks. Keep the installed fiber and the modules at CORE.

Task list:

- Identify common connector types, including UTP, STP, coaxial, and fiber.
- Categorize standard cable types and their properties, e.g., UTP, STP, coaxial, fiber; plenum vs. non-plenum properties: transmission speeds, distance, duplex, noise immunity, frequency.

## The network

After a move, two switch links are dark. A third switch has no uplink. The modem and provider line are separate samples on the bench. Leave them in place. All PCs already have addresses.

| Device | Model | Role |
|---|---|---|
| CORE | L3-24 | Central switch |
| EAST | S24 | East switch |
| WEST | S24 | West switch |
| AUX | S24 | Spare switch |
| TEST | PC | Test PC |
| A | PC | East desk |
| B | PC | West desk |
| C | PC | New desk |
| MODEM | CABLE-MODEM | Cable modem |
| ISP | ISP | Provider |

Cables:

- TEST:FastEthernet0 to CORE:GigabitEthernet1/0/1 (Cat 6 twisted pair, straight-through, RJ-45, 4 m)
- A:FastEthernet0 to EAST:FastEthernet0/1 (Cat 6 twisted pair, straight-through, shielded, RJ-45, 4 m)
- B:FastEthernet0 to WEST:FastEthernet0/1
- MODEM:Line0 to ISP:Coax1 (catv cable)
- CORE:GigabitEthernet1/1/1 to EAST:GigabitEthernet0/1 (Multimode fiber (OM3), SC, 30 m)
- CORE:GigabitEthernet1/1/2 to WEST:GigabitEthernet0/1 (Single-mode fiber (OS2), LC, 30 m)
- C:FastEthernet0 to AUX:FastEthernet0/1

Addressing plan:

| PC | Address | Switch run to CORE |
|---|---|---|
| TEST | 192.168.33.1/24 | 4 m Cat 6 UTP |
| A | 192.168.33.2/24 | EAST, 30 m OM3 |
| B | 192.168.33.3/24 | WEST, 30 m OS2 |
| C | 192.168.33.4/24 | AUX, 6 m Cat 6 UTP |

## Start

In Studio, choose **Finish one run and repair two dark links** in the Lab list, or open `examples/net-33-patch-room/net-33-patch-room.opr` with Open project. The PCs are ready. One uplink is missing and two need repairs. Use Studio for cable changes.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-33-patch-room/spec.json DEVICE
```

## Tasks

1. **Choose sockets for AUX.** Select the cables at TEST, A and MODEM. Record the port and plug at each end. Compare unshielded twisted pair (UTP), shielded twisted pair (STP) and coaxial cable. Which two share a plug shape? Join AUX to CORE with a Cat 6 cable using free copper ports. Set the category and length under Type and length. Wait 40 seconds in Realtime and run `ping 192.168.33.1` from C.
   Hint: Compare the socket on TEST with the uplink slots on EAST.
2. **Check the fit at EAST.** Try the same ping from A. Read the warning on the EAST uplink. Sketch the path from fiber plug to removable module to switch slot. Circle the part that fails to fit. Change just that part under Type and length. Wait 40 seconds and repeat the ping.
   Hint: Read which plug the slots accept before changing either module.
3. **Check the light at WEST.** Predict whether the EAST repair would help B. Select each fiber link and open Type and length to compare the plug, fiber and both module labels. Read the WEST warning. Replace only the incompatible part. After 40 seconds repeat the ping from B, then A and C. Record the three reply counts and explain why a plug can fit while a link stays down.
   Hint: A transceiver sends and receives light. Check both the wavelength and the kind of glass.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

Wait 40 seconds (`wait 40` in a terminal).

```console
C> enable
C> ping 192.168.33.1
```

You should see: 192.168.33.1 answers.

```console
A> enable
A> ping 192.168.33.1
```

You should see: 192.168.33.1 answers.

```console
B> enable
B> ping 192.168.33.1
```

You should see: 192.168.33.1 answers.

## If a check fails

- If the port list rules out a cable, compare the sockets at both ends.
- If a link is up but the first ping fails, let the switch finish starting the port.

## Go further

- Compare the modem plug with the BNC plug used on old thin Ethernet. Why would ordering just 'coax' be risky?
