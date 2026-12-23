# Fix the Wi-Fi in a vet clinic

**Course:** NET, Computer Networking task list. **Topic:** Wireless faults. **Time:** about 35 minutes.

Get all three laptops to the records server again, with the wireless network still protected by the current passphrase.

Task list:

- Troubleshoot common wired and wireless connectivity issues and select an appropriate solution to include physical and logical issues.
- Install a basic wireless network, including client configuration, access point placement and installation.
- Configure appropriate encryption, configure channels and frequencies, set ESSID and beacon, and verify installation.
- Identify the characteristics of wireless communication, including 802.11 and 802.15 standards: speeds, distance, channels, frequency, authentication, and encryption.

## The network

A vet clinic has one wireless network, Clinic, sent out by two access points. The switch SW1 powers both of them; neither has its own power supply. Last Friday the passphrase was changed to `paws-and-claws-26` and someone tidied up the switch and the access points. This morning three tickets are open: the reception laptop (LT1), the laptop on the exam room trolley (LT2) and the treatment room laptop (LT3) cannot open patient records. All of them, and the server RECORDS, belong in VLAN 10. The trolley stays in the exam room.

| Device | Model | Role |
|---|---|---|
| R1 | R2 | Router and DHCP server |
| SW1 | S8-PoE | PoE switch |
| RECORDS | SERVER | Patient records server |
| AP1 | AP | Front access point |
| AP2 | AP | Treatment room access point |
| LT1 | WLAPTOP | Reception laptop |
| LT2 | WLAPTOP | Exam room laptop |
| LT3 | WLAPTOP | Treatment room laptop |

Cables:

- R1:GigabitEthernet0/0 to SW1:GigabitEthernet0/1
- AP1:Ethernet0 to SW1:FastEthernet0/1
- AP2:Ethernet0 to SW1:FastEthernet0/2
- RECORDS:GigabitEthernet0 to SW1:FastEthernet0/3

Addressing plan:

| Device | Where it plugs in | Address | Wireless settings |
|---|---|---|---|
| R1 | SW1 Gi0/1 | 10.28.10.1/24, DHCP for VLAN 10 |  |
| RECORDS | SW1 Fa0/3 | 10.28.10.10/24 |  |
| AP1 | SW1 Fa0/1 | none | Clinic, channel 1, WPA2 |
| AP2 | SW1 Fa0/2 | none | Clinic, channel 11, WPA2 |
| LT1, LT2, LT3 | wireless | from DHCP | Clinic, passphrase paws-and-claws-26 |

## Start

In Studio, choose **Fix the Wi-Fi in a vet clinic** in the Lab list, or open `examples/net-28-clinic-wifi-faults/net-28-clinic-wifi-faults.opr` with Open project. Every device is cabled and configured, but the network has faults you must find.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-28-clinic-wifi-faults/spec.json DEVICE
```

## Tasks

1. **Take each ticket.** Press +60 s below the map so the switch ports are carrying traffic. Then on each laptop run **show wifi**, then **show ip interface brief**. Note for each one whether it has joined a network, and whether it has an address. These are two different questions.
   Hint: No network in range, a refused passphrase and a missing address point to different causes.
2. **Compare the access points with the plan.** Run **show wlan** and **show wlan clients** on AP1 and AP2, and `show power inline` and `show vlan brief` on SW1. An access point that does not answer at all is also a finding.
3. **Fix the reception laptop.** Get LT1 onto Clinic. The access points already use the new passphrase.
4. **Fix the exam room laptop.** LT2 sits where it always has. Find why it no longer hears the network and correct the cause.
   Hint: Compare what AP1 reports about itself with where LT2 is on the map. Type `wlan ?` on AP1.
5. **Fix the treatment room.** Get AP2 running and LT3 onto the records server. There is more than one thing wrong here, and the second shows only after you fix the first.
   Hint: Follow the path from the laptop: access point, its power, its switch port.
6. **Confirm and close.** Ping RECORDS (10.28.10.10) from all three laptops. Check that both access points still require the new passphrase. For each ticket, write one sentence: what the user saw, the cause, and the fix.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
SW1> enable
SW1> show power inline
```

You should see: Both access points have power.

```text
Available 67.0 W, used 30.8 W, remaining 36.2 W

Port   Setting  Power  Watts  Device        Class  Max
Fa0/1  auto     on     15.4   Access point  3      30.0
Fa0/2  auto     on     15.4   Access point  3      30.0
Fa0/3  auto     off    0.0    -             -      30.0
Fa0/4  auto     off    0.0    -             -      30.0
Fa0/5  auto     off    0.0    -             -      30.0
Fa0/6  auto     off    0.0    -             -      30.0
Fa0/7  auto     off    0.0    -             -      30.0
Fa0/8  auto     off    0.0    -             -      30.0
```

```console
AP1> enable
AP1> show wlan clients
```

You should see: The reception and exam room laptops are associated with AP1.

```console
AP2> enable
AP2> show wlan clients
```

You should see: The treatment room laptop is associated with AP2.

```console
LT1> enable
LT1> ping 10.28.10.10
```

You should see: The reception laptop reaches the records server.

```console
LT2> enable
LT2> ping 10.28.10.10
```

You should see: The exam room laptop reaches the records server.

```console
LT3> enable
LT3> ping 10.28.10.10
```

You should see: The treatment room laptop reaches the records server.

## If a check fails

- A laptop that has joined but has no address: wait half a minute, then look again. If it still has none, follow the VLAN from the access point's switch port to the router's port.
- A port that was just turned on or moved takes about half a minute before it forwards frames (spanning tree).

## Go further

- Turn AP1's range down again and find the lowest setting that still reaches the exam room. Why would a clinic not simply use the highest setting everywhere?
