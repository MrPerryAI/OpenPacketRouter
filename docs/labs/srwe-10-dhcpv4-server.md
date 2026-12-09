# Lease IPv4 addresses from a branch router

**Course:** SRWE, Switching, Routing and Wireless Essentials. **Topic:** DHCPv4. **Time:** about 20 minutes.

Use a DHCP pool to give clients an IPv4 address, subnet mask and default gateway.

Task list:

- Evaluate the proper use of addressing technologies and addressing schemes, including: subnetting: classful vs. classless, NAT, PAT, SNAT, public vs. private, DHCP, addressing schemes (unicast, multicast, broadcast).
- Explain the function of the TCP/IP protocol suite, such as FTP, DHCP, DNS.

## The network

A training room needs automatic addressing for two PCs. Both PCs and the LAN port of the branch router are cabled to the same switch. The first five usable addresses are reserved for infrastructure.

| Device | Model | Role |
|---|---|---|
| R1 | R2 | Branch router and DHCP server |
| SW1 | S8 | Training room switch |
| SEAT1 | PC | Training PC |
| SEAT2 | PC | Training PC |

Cables:

- R1:GigabitEthernet0/0 to SW1:GigabitEthernet0/1
- SEAT1:FastEthernet0 to SW1:FastEthernet0/1
- SEAT2:FastEthernet0 to SW1:FastEthernet0/2

Addressing plan:

| Device | Interface | Address | Default gateway |
|---|---|---|---|
| R1 | Gi0/0 | 10.30.0.1/28 |  |
| SEAT1 | Fa0 | DHCP in 10.30.0.0/28 | 10.30.0.1 via DHCP |
| SEAT2 | Fa0 | DHCP in 10.30.0.0/28 | 10.30.0.1 via DHCP |

## Start

In Studio, choose **Lease IPv4 addresses from a branch router** in the Lab list, or open `examples/srwe-10-dhcpv4-server/srwe-10-dhcpv4-server.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/srwe-10-dhcpv4-server/spec.json DEVICE
```

## Tasks

1. **Bring up the gateway.** Configure R1 Gi0/0 with the address in the plan and bring up the port.
2. **Define the DHCP pool.** Exclude 10.30.0.1 through 10.30.0.5. Create a pool named TRAINING for 10.30.0.0/28 and advertise 10.30.0.1 as its default router.
3. **Request and verify leases.** Set Fa0 on both PCs to use DHCP. Check the leases on R1, then confirm that each PC can reach the gateway.
   Hint: Use `ip address dhcp` on the PC interface.

## Check your work

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
SEAT1> enable
SEAT1> ping 10.30.0.1
```

You should see: The first PC can reach its gateway.

```console
SEAT2> enable
SEAT2> ping 10.30.0.1
```

You should see: The second PC can also reach its gateway.

```console
R1> enable
R1> show ip dhcp binding
```

You should see: The two leases use the first available addresses, 10.30.0.6 and 10.30.0.7.

```text
Address    Client MAC         Pool      Lease  Time left
10.30.0.6  02:00:00:00:00:0d  TRAINING  3600   3577 s
10.30.0.7  02:00:00:00:00:0e  TRAINING  3600   3577 s
```

```console
SEAT1> show ip route
```

You should see: The first PC has a default route through the gateway learned by DHCP.

```text
Legend: C = connected network, S = static route

C  10.30.0.0/28 on FastEthernet0 (directly connected)
S  0.0.0.0/0 via 10.30.0.1, out FastEthernet0
```

## If a check fails

- If only the leases are missing, check the pool network and mask against R1 Gi0/0 and verify that both PCs request DHCP.

## The finished configuration

The answer for every device is in [answer.cfg](../../examples/srwe-10-dhcpv4-server/answer.cfg). Compare it with what you typed using `show running-config`.

## Go further

- Compare the addresses in `show ip dhcp binding` with the addresses shown on the two PCs by `show ip interface brief`.
