# Serve two WLANs from a controller

**Course:** SRWE, Switching, Routing and Wireless Essentials. **Topic:** Wireless LANs. **Time:** about 30 minutes.

Configure a wireless LAN controller, join a lightweight access point, and verify that two clients on different WLANs reach their gateway.

## The network

An office needs a staff WLAN with a shared passphrase and an open guest WLAN. Both use the same wired LAN for this lab. R1 supplies DHCP to the access point and the laptops. WLC1 uses a fixed address so LAP1 can find it.

| Device | Model | Role |
|---|---|---|
| R1 | R2 | Gateway and DHCP server |
| SW1 | S8 | Office switch |
| WLC1 | WLC | Wireless LAN controller |
| LAP1 | LAP | Lightweight access point |
| LT1 | WLAPTOP | Staff laptop |
| LT2 | WLAPTOP | Guest laptop |

Cables:

- R1:GigabitEthernet0/0 to SW1:GigabitEthernet0/1
- WLC1:GigabitEthernet0 to SW1:FastEthernet0/1
- LAP1:Ethernet0 to SW1:FastEthernet0/2

Addressing plan:

| Device | Interface | Address | Wireless |
|---|---|---|---|
| R1 | Gi0/0 | 10.41.0.1/24 |  |
| WLC1 | Gi0 | 10.41.0.2/24 | WLAN 1 Staff, WLAN 2 Guest |
| LAP1 | Ethernet0 | DHCP | Controller 10.41.0.2 |
| LT1 | Wlan0 | DHCP | Staff, WPA2 personal, passphrase office-staff-26 |
| LT2 | Wlan0 | DHCP | Guest, open |

## Start

In Studio, choose **Serve two WLANs from a controller** in the Lab list, or open `examples/srwe-16-wlc-wlans/srwe-16-wlc-wlans.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/srwe-16-wlc-wlans/spec.json DEVICE
```

## Tasks

1. **Address the gateway and controller.** Set R1 Gi0/0 and WLC1 Gi0 to the addresses in the plan. Bring up R1 Gi0/0. Create a DHCP pool named OFFICE for 10.41.0.0/24 with gateway 10.41.0.1. Exclude 10.41.0.1 through 10.41.0.9.
2. **Define both WLANs.** On WLC1 create WLAN 1 named Staff and require the WPA2 passphrase office-staff-26. Create WLAN 2 named Guest with open security. Leave both WLANs enabled and untagged.
   Hint: Use `wlan ID ssid NAME` and `wlan ID security ?`.
3. **Join the access point.** Set LAP1 Ethernet0 to get an address by DHCP. Set the controller address to 10.41.0.2.
   Hint: On LAP1 use `controller 10.41.0.2`.
4. **Connect the laptops.** Select Staff on LT1 with the staff passphrase and Guest on LT2. Set both Wlan0 interfaces to use DHCP.
5. **Verify.** On WLC1 use `show wlc aps` and `show wlc wlans` to check the join state and client counts. Ping 10.41.0.1 from both laptops.

## Check your work

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
WLC1> enable
WLC1> show wlc aps
```

You should see: LAP1 has joined with a DHCP address and two clients.

```text
AP  Address  State  Clients
LAP1  10.41.0.10  joined  2
```

```console
WLC1> show wlc wlans
```

You should see: Both WLANs are enabled, untagged and have one client each.

```text
ID  SSID  Security  VLAN  State  Clients
1  Staff  WPA2-PSK  -  enabled  1
2  Guest  open  -  enabled  1
```

```console
LT1> enable
LT1> show wifi
```

You should see: LT1 is associated with Staff.

```text
State        associated
SSID         Staff
Channel      6
BSSID        02:00:00:00:00:10
Security     WPA2-PSK
```

```console
LT2> enable
LT2> show wifi
```

You should see: LT2 is associated with Guest.

```text
State        associated
SSID         Guest
Channel      6
BSSID        02:00:00:00:00:11
Security     open
```

```console
LT1> ping 10.41.0.1
```

You should see: The staff laptop reaches R1.

```console
LT2> ping 10.41.0.1
```

You should see: The guest laptop reaches R1.

## If a check fails

- If LAP1 still shows discovering, check its Ethernet0 address and compare its configured controller address with WLC1 Gi0.
- If LT1 cannot associate, compare its passphrase with the staff WLAN settings on WLC1.
- If a laptop is associated but has no address, check the DHCP pool on R1 and leave the WLAN VLAN setting blank.

## The finished configuration

The answer for every device is in [answer.cfg](../../examples/srwe-16-wlc-wlans/answer.cfg). Compare it with what you typed using `show running-config`.

## Go further

- Disable the Guest WLAN on WLC1 and check which laptop loses its association. Enable it again and check that the laptop reconnects.
