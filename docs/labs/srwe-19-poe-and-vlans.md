# Power phones and access points from a switch

**Course:** SRWE, Switching, Routing and Wireless Essentials. **Topic:** Power over Ethernet. **Time:** about 35 minutes.

Configure voice and wireless VLANs on a PoE switch, read its power table, and decide which ports get power when the budget runs short.

Task list:

- Configure a PoE switch and VLANs.
- Explain the advanced features of a switch, such as PoE, spanning tree, VLAN, trunking, port mirroring, port authentication.

## The network

A small office powers two IP phones and four access points from one switch, SW1. None of them has its own power supply. SW1 can supply 67 W in all, which is less than all six ask for. The front desk phone on Fa0/6 must always work, and the storeroom access point AP3 is the one the office can do without.

| Device | Model | Role |
|---|---|---|
| R1 | R2 | Router and DHCP server |
| SW1 | S8-PoE | PoE switch |
| PH1 | IP-PHONE | Office phone |
| AP1 | AP | Classroom access point |
| AP2 | AP | Library access point |
| AP3 | AP | Storeroom access point |
| AP4 | AP | Meeting room access point |
| PH2 | IP-PHONE | Front desk phone |
| LT1 | WLAPTOP | Meeting room laptop |

Cables:

- R1:GigabitEthernet0/0 to SW1:GigabitEthernet0/1
- PH1:FastEthernet0 to SW1:FastEthernet0/1
- AP1:Ethernet0 to SW1:FastEthernet0/2
- AP2:Ethernet0 to SW1:FastEthernet0/3
- AP3:Ethernet0 to SW1:FastEthernet0/4
- AP4:Ethernet0 to SW1:FastEthernet0/5
- PH2:FastEthernet0 to SW1:FastEthernet0/6

Addressing plan:

| VLAN | Use | SW1 ports | Gateway on R1 |
|---|---|---|---|
| 20 | Voice | Fa0/1, Fa0/6 | Gi0/0.20, 10.6.20.1/24 |
| 30 | Wireless | Fa0/2 to Fa0/5 | Gi0/0.30, 10.6.30.1/24 |

## Start

In Studio, choose **Power phones and access points from a switch** in the Lab list, or open `examples/srwe-19-poe-and-vlans/srwe-19-poe-and-vlans.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/srwe-19-poe-and-vlans/spec.json DEVICE
```

## Tasks

1. **Read the power table.** Before changing anything, run `show power inline` on SW1. Note how many watts the switch has, how many are in use, what each phone and access point draws, and which port was refused. `show logging` records the refusal.
2. **Make the VLANs.** On SW1 create VLAN 20 (VOICE) and VLAN 30 (WIRELESS). Make Fa0/1 and Fa0/6 access ports with voice VLAN 20, make Fa0/2 to Fa0/5 access ports in VLAN 30, and make Gi0/1 a trunk.
3. **Route and hand out addresses.** On R1 bring up Gi0/0, create subinterfaces Gi0/0.20 and Gi0/0.30 with the gateway addresses in the plan, exclude .1 through .9 from DHCP in both subnets, and create DHCP pools VOICE and WIRELESS for the two subnets.
4. **Free power for the meeting room.** Stop SW1 supplying power on the storeroom port, Fa0/4. Wait a few seconds for the switch to detect AP4, then run `show power inline` on SW1 again. The refused access point should now be powered, and AP3 should be off.
   Hint: Type `power inline ?` in interface configuration mode.
5. **Protect the front desk phone.** Set aside 7 W for Fa0/6 so that the front desk phone is powered ahead of ports left on automatic. Then check `show power inline` on SW1 for that port alone.
   Hint: A static port takes a maximum in milliwatts.
6. **Use the meeting room network.** On AP4 set the SSID Meeting on channel 11 with WPA2 and the passphrase meeting-room-26. On LT1 join it and ask for an address on Wlan0 by DHCP. Ping the wireless gateway from LT1, and run `show phone` on each phone.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
SW1> enable
SW1> show power inline
```

You should see: Fa0/4 is set to never and is off. The meeting room access point on Fa0/5 is powered, and Fa0/6 is static.

```text
Available 67.0 W, used 60.2 W, remaining 6.8 W

Port   Setting  Power  Watts  Device        Class  Max
Fa0/1  auto     on     7.0    IP phone      2      30.0
Fa0/2  auto     on     15.4   Access point  3      30.0
Fa0/3  auto     on     15.4   Access point  3      30.0
Fa0/4  never    off    0.0    -             -      30.0
Fa0/5  auto     on     15.4   Access point  3      30.0
Fa0/6  static   on     7.0    IP phone      2      7.0
Fa0/7  auto     off    0.0    -             -      30.0
Fa0/8  auto     off    0.0    -             -      30.0
```

```console
SW1> show power inline fa0/6
```

You should see: The front desk phone has its 7 W set aside.

```text
Available 67.0 W, used 60.2 W, remaining 6.8 W

Port   Setting  Power  Watts  Device    Class  Max
Fa0/6  static   on     7.0    IP phone  2      7.0
```

```console
SW1> show vlan brief
```

You should see: Both VLANs exist, and the four access point ports are in VLAN 30. The phones show their voice VLAN in the next checks.

```text
VLAN  Name                Status  Access ports
1     default             active  Fa0/1, Fa0/6, Fa0/7, Fa0/8
20    VOICE               active  -
30    WIRELESS            active  Fa0/2, Fa0/3, Fa0/4, Fa0/5
1002  fddi-default        active  -
1003  token-ring-default  active  -
1004  fddinet-default     active  -
1005  trnet-default       active  -

Trunk  Allowed VLANs  Native
Gi0/1  1-4094         1
```

```console
PH1> enable
PH1> show phone
```

You should see: The office phone learned voice VLAN 20 and has an address in it.

```text
IP phone (teaching model)
  State: ready
  MAC address: 0200.0000.000d
  Calls: not available. No call manager address: the DHCP server sent no option 150
  Voice VLAN: 20 (learned from CDP, frames tagged)
  IPv4 address: 10.6.20.10/24 (DHCP)
  Switch: Switch, port FastEthernet0/1
  Ports: Fa0 to the switch, Fa1 to the PC (passes the PC's traffic through untagged)
```

```console
PH2> enable
PH2> show phone
```

You should see: The front desk phone is working too.

```text
IP phone (teaching model)
  State: ready
  MAC address: 0200.0000.0017
  Calls: not available. No call manager address: the DHCP server sent no option 150
  Voice VLAN: 20 (learned from CDP, frames tagged)
  IPv4 address: 10.6.20.11/24 (DHCP)
  Switch: Switch, port FastEthernet0/6
  Ports: Fa0 to the switch, Fa1 to the PC (passes the PC's traffic through untagged)
```

```console
LT1> enable
LT1> ping 10.6.30.1
```

You should see: The meeting room laptop reaches its gateway through AP4, which SW1 powers.

## If a check fails

- On SW1, `show power inline` says why a port was refused. A refused port is tried again as soon as enough watts are free. While the switch checks the device again, the port can show off with watts already set aside.
- A phone with no address usually means the voice VLAN is missing on its port, Gi0/1 is not a trunk, or the DHCP pool does not match the subinterface.
- If LT1 does not see the network Meeting, check that AP4 has power.

## Go further

- Set Fa0/4 back with `power inline auto`. Which device is refused now, and why that one?
- Try `power inline auto max 7000` on an access point port and read the reason in `show power inline` on SW1.
