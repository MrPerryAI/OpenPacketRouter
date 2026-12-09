# Find three addressing faults

**Course:** NET, Computer Networking task list. **Topic:** Troubleshooting. **Time:** about 40 minutes.

Use ping, ipconfig and the router's tables to find a shut interface, a wrong mask and a wrong default gateway, one layer at a time.

Task list:

- Implement network troubleshooting methodologies.
- Troubleshoot common wired and wireless connectivity issues and select an appropriate solution to include physical and logical issues.
- Evaluate the proper use of addressing technologies and addressing schemes, including: subnetting: classful vs. classless, NAT, PAT, SNAT, public vs. private, DHCP, addressing schemes (unicast, multicast, broadcast).
- Utilize command line/graphical tools and interpret the output to verify functionality including, Traceroute, Ipconfig, Ifconfig, and Ping.

## The network

A records clerk at USER cannot open files on FILES. The network was working yesterday. A technician changed settings on the router and the PC during the night. Everything is cabled correctly, so the faults are in the configuration.

| Device | Model | Role |
|---|---|---|
| USER | PC | Records clerk PC |
| R1 | R2 | Office router |
| FILES | SERVER | File server |

Cables:

- USER:FastEthernet0 to R1:GigabitEthernet0/0
- R1:GigabitEthernet0/1 to FILES:GigabitEthernet0

Addressing plan:

| Device | Interface | IPv4 address | Default gateway |
|---|---|---|---|
| USER | Fa0 | 10.60.1.10/24 | 10.60.1.1 |
| R1 | Gi0/0 | 10.60.1.1/24 |  |
| R1 | Gi0/1 | 10.60.2.1/24 |  |
| FILES | Gi0 | 10.60.2.200/24 | 10.60.2.1 |

## Start

In Studio, choose **Find three addressing faults** in the Lab list, or open `examples/net-02-fix-address-faults/net-02-fix-address-faults.opr` with Open project. Every device is cabled and configured, but the network has faults you must find.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-02-fix-address-faults/spec.json DEVICE
```

## Tasks

1. **Confirm the symptom.** On USER, ping FILES at 10.60.2.200. Note what the PC prints. Then run `ipconfig` and compare each value with the plan.
2. **Test the nearest device first.** From USER, ping its own router port, 10.60.1.1. If that works, the cable, the PC address and the router's LAN port are fine. Check the PC's default gateway: a PC sends everything for another subnet to it.
3. **Check the router.** On R1, run `show ip interface brief` and `show ip route`. Look for an interface that is down and a connected route with the wrong prefix length.
4. **Fix one fault at a time.** After each fix, repeat the ping from USER. The first fix will not make the ping work, because the faults hide each other.
5. **Confirm both directions.** Ping FILES from USER and USER from FILES.

## Check your work

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
USER> enable
USER> ipconfig
```

You should see: USER's default gateway is the router's LAN address.

```text
IP configuration for USER

Adapter FastEthernet0
  IPv4 address ..... 10.60.1.10
  Subnet mask ...... 255.255.255.0
  Default gateway .. 10.60.1.1
```

```console
R1> enable
R1> show ip interface brief
```

You should see: Gi0/1 is up with its address.

```text
Interface  Address       Method  Admin  Link  Protocol
Gi0/0      10.60.1.1/24  manual  up     up    up
Gi0/1      10.60.2.1/24  manual  up     up    up
Se0/1/0    -             none    down   down  down
Se0/1/1    -             none    down   down  down
```

```console
R1> show ip route
```

You should see: The connected route for the server subnet is a /24.

```text
Legend: C = connected network, S = static route

C  10.60.1.0/24 on GigabitEthernet0/0 (directly connected)
C  10.60.2.0/24 on GigabitEthernet0/1 (directly connected)
```

```console
USER> ping 10.60.2.200
```

You should see: FILES answers USER.

```console
FILES> enable
FILES> ping 10.60.1.10
```

You should see: USER answers FILES.

## If a check fails

- If ping to 10.60.1.1 fails, check USER's address and mask before anything on the router.
- If the router shows Gi0/1 up but the ping to FILES still fails, compare the mask on Gi0/1 with the mask in the plan.

## The fixes

The faults and the fix for every device are in [answer.cfg](../../examples/net-02-fix-address-faults/answer.cfg). Compare it with what you typed using `show running-config`.

## Go further

- Break one fault again on purpose, then predict which of USER's pings will fail before you run them.
