# Relay DHCP to a server on another subnet

**Course:** SRWE, Switching, Routing and Wireless Essentials. **Topic:** DHCPv4. **Time:** about 25 minutes.

Use a helper address on the client-facing router interface to obtain a lease from a remote pool.

Task list:

- Evaluate the proper use of addressing technologies and addressing schemes, including: subnetting: classful vs. classless, NAT, PAT, SNAT, public vs. private, DHCP, addressing schemes (unicast, multicast, broadcast).
- Explain the function of the TCP/IP protocol suite, such as FTP, DHCP, DNS.

## The network

A community centre keeps its DHCP server in a separate subnet from the front desk. The desk PC is cabled through a switch to R1 Gi0/0. R1 Gi0/1, the server and a maintenance PC are cabled to the server-room switch.

| Device | Model | Role |
|---|---|---|
| R1 | R2 | DHCP relay |
| SW1 | S8 | Desk access switch |
| DESK | PC | DHCP client |
| LEASES | SERVER | DHCP server |
| SW2 | S8 | Server-room switch |
| MAINT | PC | Maintenance PC |

Cables:

- DESK:FastEthernet0 to SW1:FastEthernet0/1
- R1:GigabitEthernet0/0 to SW1:GigabitEthernet0/1
- R1:GigabitEthernet0/1 to SW2:GigabitEthernet0/1
- LEASES:GigabitEthernet0 to SW2:FastEthernet0/1
- MAINT:FastEthernet0 to SW2:FastEthernet0/2

Addressing plan:

| Device | Interface | Address | Default gateway |
|---|---|---|---|
| R1 | Gi0/0 | 10.31.10.1/24 |  |
| R1 | Gi0/1 | 10.31.20.1/24 |  |
| LEASES | Gi0 | 10.31.20.10/24 | 10.31.20.1 |
| MAINT | Fa0 | DHCP in 10.31.20.0/24 | 10.31.20.1 via DHCP |
| DESK | Fa0 | DHCP in 10.31.10.0/24 | 10.31.10.1 via DHCP |

## Start

In Studio, choose **Relay DHCP to a server on another subnet** in the Lab list, or open `examples/srwe-11-dhcpv4-relay/srwe-11-dhcpv4-relay.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/srwe-11-dhcpv4-relay/spec.json DEVICE
```

## Tasks

1. **Configure both subnets.** Address and enable both router interfaces. Set the DHCP server's fixed address and gateway from the plan.
2. **Set up both pools.** On LEASES, exclude .1 through .20 in each subnet. Create the local MAINT pool for 10.31.20.0/24 first, with gateway 10.31.20.1. Then create the DESK pool for 10.31.10.0/24 with gateway 10.31.10.1.
3. **Relay and test DHCP.** Set a helper address of 10.31.20.10 on R1 Gi0/0. Set both PCs to DHCP on Fa0. Confirm the client lease on LEASES, then ping LEASES from DESK.

## Check your work

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
R1> enable
R1> show running-config
```

You should see: The helper address is on the client-facing interface.

```console
DESK> enable
DESK> ping 10.31.10.1
```

You should see: DESK can reach the gateway it learned by DHCP.

```console
DESK> ping 10.31.20.10
```

You should see: DESK can reach LEASES across the router.

```console
LEASES> enable
LEASES> show ip dhcp binding
```

You should see: The server has a lease for each client, from the remote DESK pool and the local MAINT pool.

```text
Address      Client MAC         Pool   Lease  Time left
10.31.20.21  02:00:00:00:00:19  MAINT  3600   3577 s
10.31.10.21  02:00:00:00:00:0d  DESK   3600   3577 s
```

## If a check fails

- If DESK gets no lease, check that the helper is on Gi0/0 and the server has a route back through 10.31.20.1.

## The finished configuration

The answer for every device is in [answer.cfg](../../examples/srwe-11-dhcpv4-relay/answer.cfg). Compare it with what you typed using `show running-config`.

## Go further

- Check `show ip route` on DESK and identify the default route supplied by the remote pool.
