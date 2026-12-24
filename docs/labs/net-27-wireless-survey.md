# Survey a floor and fix a slow wireless client

**Course:** NET, Computer Networking task list. **Topic:** Wireless networks. **Time:** about 30 minutes.

Stop the two access points sharing one channel and make the slow laptop fast. Signal strength, speeds and walls are a simplified model of a real floor.

Task list:

- Identify the characteristics of wireless communication, including 802.11 and 802.15 standards: speeds, distance, channels, frequency, authentication, and encryption.

## The network

An office floor has two access points joined by a switch, with a file server on the same switch. A meeting room in the east half has solid walls. People at the west end say the wireless is slow, although their laptops are new. Whoever installed the access points left both on channel 6.

| Device | Model | Role |
|---|---|---|
| SW | S24 | Switch |
| SRV | SERVER | File server |
| AP-WEST | AP | Older access point at the west end |
| AP-EAST | AP | Access point at the east end |
| LT-WEST | WLAPTOP | New laptop, west desks |
| LT-ROOM | WLAPTOP | Laptop in the meeting room |

Cables:

- SRV:GigabitEthernet0 to SW:FastEthernet0/3
- AP-WEST:Ethernet0 to SW:FastEthernet0/1
- AP-EAST:Ethernet0 to SW:FastEthernet0/2

Addressing plan:

| Device | IPv4 address | Note |
|---|---|---|
| SRV | 10.25.0.10/24 |  |
| LT-WEST | 10.25.0.11/24 | 802.11ax adapter |
| LT-ROOM | 10.25.0.12/24 | 802.11ax adapter |
| AP-WEST |  | can run 802.11a, b, g, n, ac or ax |
| AP-EAST |  | can run 802.11a, b, g, n, ac or ax |

## Start

In Studio, choose **Survey a floor and fix a slow wireless client** in the Lab list, or open `examples/net-27-wireless-survey/net-27-wireless-survey.opr` with Open project. Every device is cabled and configured, but the network has faults you must find.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-27-wireless-survey/spec.json DEVICE
```

## Tasks

1. **Survey the floor.** On AP-WEST and then AP-EAST run `show wlan clients`. Write down each laptop's signal in dBm, the standard used and the speed. In Studio, select an access point to see its range, and point at a wireless link to read the same figures.
   Hint: A signal nearer to 0 is stronger: -50 dBm is stronger than -70 dBm.
2. **Time a transfer.** Wait half a minute for the switch ports to start. From LT-WEST run `speedtest 10.25.0.10`, then the same from LT-ROOM.
3. **Explain what you see.** Run `show wlan` on each access point. Which channel is it on, and who shares its air? Why is LT-WEST slow when its adapter is new?
   Hint: A link uses the newest standard that both ends speak.
4. **Pick channels.** Give the two access points channels that do not overlap. At 2.4 GHz only 1, 6 and 11 are clear of each other; the 5 GHz channels 36 and up are separate from all of them.
   Hint: wlan channel 11 stays at 2.4 GHz. For wlan channel 36, give the access point wlan standard 802.11ax first: 802.11g has no 5 GHz.
5. **Pick standards.** Move AP-WEST to a newer standard and test the laptop again. A higher frequency and a wider channel carry more, but reach less far.
   Hint: wlan standard 802.11ax. wlan width 40 or 80 on a 5 GHz channel.
6. **Check the meeting room.** LT-ROOM needs 30 Mb/s through the wall. Try a newer standard on AP-EAST, at 2.4 GHz and at 5 GHz, and keep the better choice.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
AP-WEST> enable
AP-WEST> show wlan
```

You should see: AP-WEST runs a newer standard on a channel of its own.

```text
State        up
SSID         Floor
Channel      36
BSSID        02:00:00:00:00:1e
Security     open
Range        40 m
Hidden       no
Standard     802.11ax
Band         5 GHz
Width        20 MHz
```

```console
AP-WEST> show wlan clients
```

You should see: LT-WEST's signal and speed.

```text
LT-WEST  02:00:00:00:00:21  associated  -64 dBm  802.11ax 86 Mb/s
```

```console
AP-EAST> enable
AP-EAST> show wlan clients
```

You should see: LT-ROOM's signal and speed through the wall.

```text
LT-ROOM  02:00:00:00:00:22  associated  -71 dBm  802.11ax 34.4 Mb/s
```

```console
LT-WEST> enable
LT-WEST> speedtest 10.25.0.10
```

You should see: A download many times faster than before.

```text
Speed test with 10.25.0.10: 40.6 kB each way
Delay to the first data: 12.1 ms
Download:  29 of 29 pieces in 15.9 ms, 83.5 Mb/s
Upload:    29 of 29 pieces in 6.9 ms, 83.5 Mb/s
```

## If a check fails

- If a laptop is not connected, check that the access point's network name is Floor and that the laptop is in range.
- If the speed did not change, run `show wlan clients` and see which standard the link really uses.
- If two access points still share air, their channels overlap: at 2.4 GHz they must be at least five numbers apart.

## Go further

- Move LT-WEST farther from AP-WEST and watch the speed fall with the signal.
- Draw a second wall between AP-WEST and its laptop and compare 2.4 GHz with 5 GHz.
