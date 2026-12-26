# Join a laptop to a WPA2 wireless network

**Course:** SRWE, Switching, Routing and Wireless Essentials. **Topic:** Wireless LANs. **Time:** about 25 minutes.

Configure an access point, connect a wireless client with the passphrase, and verify the association and the client's DHCP lease.

Task list:

- Install a basic wireless network, including client configuration, access point placement and installation.
- Configure appropriate encryption, configure channels and frequencies, set ESSID and beacon, and verify installation.
- Identify the characteristics of wireless communication, including 802.11 and 802.15 standards: speeds, distance, channels, frequency, authentication, and encryption.

## The network

A meeting room needs a wireless network named Meeting. The access point is cabled to the room switch, and the branch router already hands out addresses once its pool exists. The laptop is within range of the access point. Use channel 6 and the passphrase meeting-room-26.

| Device | Model | Role |
|---|---|---|
| R1 | R2 | Branch router and DHCP server |
| SW1 | S8 | Meeting room switch |
| AP1 | AP | Access point |
| LT1 | WLAPTOP | Wireless laptop |

Cables:

- R1:GigabitEthernet0/0 to SW1:GigabitEthernet0/1
- AP1:Ethernet0 to SW1:FastEthernet0/1

Addressing plan:

| Device | Interface | Address | Wireless |
|---|---|---|---|
| R1 | Gi0/0 | 10.40.0.1/24 |  |
| AP1 | Ethernet0 | none (bridges to the LAN) | SSID Meeting, channel 6, WPA2 |
| LT1 | Wlan0 | DHCP in 10.40.0.0/24 | SSID Meeting, passphrase meeting-room-26 |

## Start

In Studio, choose **Join a laptop to a WPA2 wireless network** in the Lab list, or open `examples/srwe-15-wireless-lan/srwe-15-wireless-lan.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/srwe-15-wireless-lan/spec.json DEVICE
```

## Tasks

1. **Bring up the gateway and its pool.** Configure R1 Gi0/0 with the address in the plan and bring up the port. Create a DHCP pool named MEETING for 10.40.0.0/24 with 10.40.0.1 as the default router, and exclude 10.40.0.1 through 10.40.0.9.
2. **Configure the access point.** On AP1 set the SSID to Meeting, the channel to 6 and WPA2 security with the passphrase meeting-room-26.
   Hint: The commands start with `wlan`. Type `wlan ?` to list them.
3. **Connect the laptop.** On LT1 select the network Meeting with the same passphrase, and set Wlan0 to get its address by DHCP.
   Hint: The wireless client commands start with `wifi`.
4. **Verify.** On AP1 check that LT1 is associated, then ping the gateway from LT1.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
AP1> enable
AP1> show wlan
```

You should see: The access point advertises Meeting on channel 6 with WPA2 security.

```text
State        up
SSID         Meeting
Channel      6
BSSID        02:00:00:00:00:0e
Security     WPA2-PSK
Range        40 m
Hidden       no
```

```console
AP1> show wlan clients
```

You should see: LT1 is associated with AP1.

```text
LT1  02:00:00:00:00:0f  associated
```

```console
LT1> enable
LT1> show wifi
```

You should see: LT1 is associated with the network Meeting.

```text
State        associated
SSID         Meeting
Channel      6
BSSID        02:00:00:00:00:0e
Security     WPA2-PSK
```

```console
LT1> ping 10.40.0.1
```

You should see: The laptop reaches its gateway across the access point and the switch.

## If a check fails

- If `show wifi` on LT1 says the passphrase is wrong, the passphrase on LT1 differs from the one on AP1. Both are case sensitive.
- If LT1 is associated but has no address, check the DHCP pool network and mask against R1 Gi0/0, and that the port to SW1 is up.
- If LT1 does not see the network, check that the SSID is spelled the same on both devices.

## Go further

- Change the passphrase on AP1 and watch what LT1 reports. Then type the new passphrase on LT1.
- Move LT1 out of range on the Studio map and run `show wifi` on LT1 to check whether it can still reach AP1.
