# Choose the right cable for four runs

**Course:** NET, Computer Networking task list. **Topic:** Cables and connectors. **Time:** about 25 minutes.

Get every computer to the file server by choosing cable that suits each run.

Task list:

- Categorize standard cable types and their properties, e.g., UTP, STP, coaxial, fiber; plenum vs. non-plenum properties: transmission speeds, distance, duplex, noise immunity, frequency.
- Identify common connector types, including UTP, STP, coaxial, and fiber.

## The network

A company has its file server in a rack next to the core switch, an office down the hall, an annex at the far end of the same building and a second building across the parking lot. The installer's notes give the route of each run: 3 m in the rack, 95 m to the office, 160 m to the annex and 900 m to the other building. The office PC works. The annex and the other building do not.

| Device | Model | Role |
|---|---|---|
| CORE | L3-24 | Core switch |
| RACK | S24 | Server rack switch |
| ANNEX | S24 | Annex switch |
| BRANCH | S24 | Switch in the other building |
| SERVER | SERVER | File server |
| OFFICE | PC | Office PC |
| ANNEXPC | PC | Annex PC |
| BRANCHPC | PC | PC in the other building |

Cables:

- CORE:GigabitEthernet1/1/1 to RACK:GigabitEthernet0/1 (Twinax direct attach (DAC), SFP, 3 m)
- CORE:GigabitEthernet1/0/1 to OFFICE:FastEthernet0 (Cat 6 twisted pair, straight-through, plenum, RJ-45, 95 m)
- CORE:GigabitEthernet1/0/2 to ANNEX:FastEthernet0/24 (Cat 6 twisted pair, crossover, RJ-45, 160 m)
- CORE:GigabitEthernet1/1/2 to BRANCH:GigabitEthernet0/1 (Multimode fiber (OM3), LC, 900 m)
- SERVER:GigabitEthernet0 to RACK:FastEthernet0/1
- ANNEXPC:FastEthernet0 to ANNEX:FastEthernet0/1
- BRANCHPC:FastEthernet0 to BRANCH:FastEthernet0/1

Addressing plan:

| Device | Address |
|---|---|
| SERVER | 192.168.14.10/24 |
| OFFICE | 192.168.14.21/24 |
| ANNEXPC | 192.168.14.31/24 |
| BRANCHPC | 192.168.14.41/24 |

## Start

In Studio, choose **Choose the right cable for four runs** in the Lab list, or open `examples/net-18-cables-and-connectors/net-18-cables-and-connectors.opr` with Open project. Every device is cabled and configured, but the network has faults you must find.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-18-cables-and-connectors/spec.json DEVICE
```

## Tasks

1. **Read the four runs.** Select each of the four cables that leave CORE and note its type, connector, length and speed. Ping the server (192.168.14.10) from OFFICE. Decide which two runs cannot work, and why.
   Hint: A cable that cannot work is drawn as down, and its card gives the reason. The addresses are already set.
2. **Replace the annex run.** Choose a cable that reaches 160 m and use it between CORE and ANNEX, on ports that take it. On the cable, open Type and length and give what you chose, the module at each end and the length of the run. Wait half a minute in Realtime for the ports to start, then ping the server from ANNEXPC.
   Hint: Both switches have SFP ports. Delete the old cable, then cable the SFP ports with fiber.
3. **Fix the run to the other building.** Choose fiber and modules that reach 900 m, and set them under Type and length, keeping the length of the run. Ping the server from BRANCHPC.
   Hint: Put the same kind of module at both ends. An SX module works only on multimode fiber; LX works on both, within the fiber's reach.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
CORE> enable
CORE> show interfaces GigabitEthernet1/0/1
```

You should see: The office run is Cat 6 and is up: 95 m is inside the 100 m limit.

```text
GigabitEthernet1/0/1 is up
  Speed auto, duplex auto, link rate 100 Mb/s
  Frames on the cable: 53 sent, 0 received
  30 second input rate 0 bits/sec, 0 packets/sec
  30 second output rate 310 bits/sec, 1 packets/sec
  0 packets input, 0 bytes, 0 input drops
  0 input errors, 0 CRC, 0 runts, 0 giants
  53 packets output, 3538 bytes, 0 output drops
  Cable: Cat 6 twisted pair, straight-through, plenum, RJ-45 connector, 95 m, running at 100 Mb/s
```

```console
ANNEXPC> enable
ANNEXPC> ping 192.168.14.10
```

You should see: The annex PC reaches the server.

```console
BRANCHPC> enable
BRANCHPC> ping 192.168.14.10
```

You should see: The PC in the other building reaches the server.

```console
CORE> show interfaces GigabitEthernet1/1/2
```

You should see: The run to the other building is single-mode fiber and is up.

```text
GigabitEthernet1/1/2 is up
  Speed auto, duplex auto, link rate 1000 Mb/s
  Frames on the cable: 66 sent, 16 received
  30 second input rate 102 bits/sec, 0 packets/sec
  30 second output rate 375 bits/sec, 1 packets/sec
  16 packets input, 1154 bytes, 0 input drops
  0 input errors, 0 CRC, 0 runts, 0 giants
  66 packets output, 4370 bytes, 0 output drops
  Cable: Single-mode fiber (OS2), LC connector, 900 m, running at 1 Gb/s
```

## If a check fails

- If a new fiber cable stays down, read the reason on its card: both ends need the same kind of module, and SX works only on multimode fiber.
- If the annex PC still cannot reach the server, check that the new cable ends on ANNEX Gi0/1 or Gi0/2 and on a CORE SFP port.

## Go further

- Change the rack cable to 10 m and see what its card says about how far twinax reaches.
- Change the connector on a fiber run to SC and see what the card says.
