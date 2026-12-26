# Hand out IPv6 settings with DHCPv6

**Course:** SRWE, Switching, Routing and Wireless Essentials. **Topic:** DHCPv6. **Time:** about 30 minutes.

Give one LAN only a DNS server and domain name, and give the LAN behind another router addresses from a central pool.

Task list:

- Evaluate the proper use of addressing technologies and addressing schemes, including: subnetting: classful vs. classless, NAT, PAT, SNAT, public vs. private, DHCP, addressing schemes (unicast, multicast, broadcast).
- Explain the function of the TCP/IP protocol suite, such as FTP, DHCP, DNS.

## The network

A print shop has an office LAN on R1 and a press-room LAN on R2. R1 keeps both DHCPv6 pools. R2 passes the press room's requests on to R1.

| Device | Model | Role |
|---|---|---|
| R1 | R2 | DHCPv6 server |
| R2 | R2 | Relay router |
| OFFICE | PC | Office PC |
| PRESS | PC | Press-room PC |

Cables:

- R1:GigabitEthernet0/0 to OFFICE:FastEthernet0
- R1:GigabitEthernet0/1 to R2:GigabitEthernet0/1
- R2:GigabitEthernet0/0 to PRESS:FastEthernet0

Addressing plan:

| Device | Interface | IPv6 address |
|---|---|---|
| R1 | GigabitEthernet0/0 | 2001:db8:21:1::1/64 |
| R1 | GigabitEthernet0/1 | 2001:db8:21:12::1/64 |
| R2 | GigabitEthernet0/1 | 2001:db8:21:12::2/64 |
| R2 | GigabitEthernet0/0 | 2001:db8:21:2::1/64 |

## Start

In Studio, choose **Hand out IPv6 settings with DHCPv6** in the Lab list, or open `examples/srwe-21-dhcpv6/srwe-21-dhcpv6.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/srwe-21-dhcpv6/spec.json DEVICE
```

## Tasks

1. **Address and route.** Set the router names with `hostname R1` and `hostname R2`. Bring up all four router ports with `no shutdown`. Give both routers the addresses in the plan, type `ipv6 unicast-routing` on both (this turns on router advertisements; a Cisco router has it off until you type it), and add the two static routes: R1 needs the press-room prefix, R2 needs the office prefix.
2. **Stateless pool for the office.** On R1, create the pool OFFICE with a DNS server of 2001:db8:21::53 and the domain name shop.example. Serve it on GigabitEthernet0/0 and set the flag that tells hosts to ask for other settings.
   Hint: `ipv6 dhcp pool OFFICE`, then `ipv6 dhcp server OFFICE` and `ipv6 nd other-config-flag` on the interface.
3. **Stateful pool for the press room.** On R1, create the pool PRESS with the prefix 2001:db8:21:2::/64 and the same DNS server. Serve it on the link to R2.
4. **Relay.** On R2's press-room interface, set the managed address flag and send DHCPv6 requests to R1's address on the link between the routers.
   Hint: `ipv6 dhcp relay destination 2001:db8:21:12::1`
5. **Set up the PCs.** On each PC's FastEthernet0, enable `ipv6 address autoconfig` and `ipv6 dhcp client`. On each PC, use `show ipv6 dhcp` to see what it received.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
OFFICE> enable
OFFICE> show ipv6 dhcp
```

You should see: OFFICE received its DNS server without taking an address from the server.

```text
Interface      DHCPv6                 Address  DNS server
FastEthernet0  DNS settings received           2001:db8:21::53
```

```console
PRESS> enable
PRESS> show ipv6 dhcp
```

You should see: PRESS leased an address from the PRESS pool through the relay.

```text
Interface      DHCPv6          Address              DNS server
FastEthernet0  Address leased  2001:db8:21:2::1000  2001:db8:21::53
```

```console
R2> enable
R2> show ipv6 dhcp
```

You should see: R2 is relaying to R1.

```text
Interface           DHCPv6                      Address  DNS server
GigabitEthernet0/0  Relay to 2001:db8:21:12::1
```

```console
PRESS> ping 2001:db8:21:1::1
```

You should see: PRESS reaches the office side of R1.

## If a check fails

- If PRESS has no address, check the managed flag and the relay line on R2's GigabitEthernet0/0, then R1's route back to 2001:db8:21:2::/64.
- If OFFICE has no DNS server, check the other-config flag and the pool name on R1's GigabitEthernet0/0.

## Go further

- Capture the exchange in Simulation mode and compare the messages on the press-room cable with those between the routers.
