# Serve two WLANs from a controller

**Course:** SRWE, Switching, Routing and Wireless Essentials. **Topic:** Wireless LANs. **Time:** about 30 minutes.

Configure a wireless LAN controller, join a lightweight access point, and verify that each WLAN puts its clients in the assigned VLAN.

Task list:

- Install a basic wireless network, including client configuration, access point placement and installation.
- Configure appropriate encryption, configure channels and frequencies, set ESSID and beacon, and verify installation.

## The network

An office needs a staff WLAN with a shared passphrase and an open guest WLAN. Staff uses VLAN 20 and Guest uses VLAN 30. The AP uplink carries both WLAN VLANs and uses the native VLAN for management. R1 routes the three networks and provides DHCP.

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
| R1 | Gi0/0 | 10.41.0.1/24 | Management, untagged |
| R1 | Gi0/0.20 | 10.41.20.1/24 | Staff gateway, VLAN 20 |
| R1 | Gi0/0.30 | 10.41.30.1/24 | Guest gateway, VLAN 30 |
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

1. **Address the gateway and controller.** Set the management addresses in the plan. Bring up R1 Gi0/0. Add two tagged subinterfaces for VLANs 20 and 30. Create DHCP pools for all three /24 networks, named OFFICE for management, STAFF for VLAN 20 and GUEST for VLAN 30, and exclude the first nine usable addresses of each subnet.
2. **Configure the switch.** Create VLANs 20 and 30. Set SW1 Gi0/1 and Fa0/2 to trunk mode. Allow VLANs 1, 20 and 30 and leave VLAN 1 native. Make SW1 Fa0/1, the port to the WLC, an access port with `switchport mode access` and leave it in VLAN 1.
3. **Define both WLANs.** Open the Wireless tab on WLC1. Add WLAN 1 named Staff on VLAN 20 and require the WPA2 passphrase office-staff-26. Add WLAN 2 named Guest on VLAN 30 with open security. Leave both WLANs enabled.
   Hint: Use `wlan ID ssid NAME` and `wlan ID security ?`.
4. **Join the access point.** Set LAP1 Ethernet0 to get an address by DHCP. Set the controller address to 10.41.0.2.
   Hint: On LAP1 use `controller 10.41.0.2`.
5. **Connect the laptops.** Select Staff on LT1 with the staff passphrase and Guest on LT2. Set both Wlan0 interfaces to use DHCP.
6. **Verify.** On WLC1 use `show wlc aps` and `show wlc wlans` to check the join state and client counts. Ping 10.41.20.1 from Staff and 10.41.30.1 from Guest.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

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

You should see: Staff is on VLAN 20 and Guest is on VLAN 30. Each has one client.

```text
ID  SSID  Security  VLAN  State  Clients
1  Staff  WPA2-PSK  20  enabled  1
2  Guest  open  30  enabled  1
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
LT1> show ip interface brief
```

You should see: LT1 has a VLAN 20 address.

```text
Interface  Address         Method  Admin  Link
Wlan0      10.41.20.10/24  dhcp    up     up
```

```console
LT2> show ip interface brief
```

You should see: LT2 has a VLAN 30 address.

```text
Interface  Address         Method  Admin  Link
Wlan0      10.41.30.10/24  dhcp    up     up
```

```console
LT1> ping 10.41.20.1
```

You should see: The staff laptop reaches R1.

```console
LT2> ping 10.41.30.1
```

You should see: The guest laptop reaches R1.

## If a check fails

- If LAP1 still shows discovering, check its Ethernet0 address and compare its configured controller address with WLC1 Gi0.
- If LT1 cannot associate, compare its passphrase with the staff WLAN settings on WLC1.
- If a laptop is associated but has no address, check the WLAN VLAN, both trunks and the DHCP pool for that VLAN.

## Go further

- Disable the Guest WLAN on WLC1 and check which laptop loses its association. Enable it again and check that the laptop reconnects.
