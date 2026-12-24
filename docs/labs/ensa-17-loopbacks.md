# Reach a router by its loopback

**Course:** ENSA, Enterprise Networking, Security and Automation. **Topic:** OSPF. **Time:** about 15 minutes.

Reach a loopback from a second router and identify its host route.

Task list:

- Identify common IPv4 and IPv6 routing protocols, including link state, distance vector, and hybrid protocols.
- Explain the purpose and properties of routing, including IGP vs. EGP, static vs. dynamic, next hop, interpret routing tables and how they pertain to path selection, convergence (steady state).

## The network

A monitoring station needs one address for a router even as its physical links change.

| Device | Model | Role |
|---|---|---|
| EDGE | R4321 | Monitored router |
| CORE | R4331 | Monitoring site |
| SW | S2960 | Transit switch |

Cables:

- EDGE:GigabitEthernet0/0/0 to SW:GigabitEthernet0/1
- CORE:GigabitEthernet0/0/0 to SW:GigabitEthernet0/2

Addressing plan:

| Device | Interface | Address |
|---|---|---|
| EDGE | G0/0/0 | 10.0.0.1/30 |
| CORE | G0/0/0 | 10.0.0.2/30 |
| EDGE | Loopback0 | 192.0.2.7/24 |

## Start

In Studio, choose **Reach a router by its loopback** in the Lab list, or open `examples/ensa-17-loopbacks/ensa-17-loopbacks.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/ensa-17-loopbacks/spec.json DEVICE
```

## Tasks

1. **Connect both routers.** Set the transit addresses and bring up both Gigabit ports. Leave SW at its defaults.
2. **Create a loopback.** On EDGE enter `interface loopback 0` and assign the address in the plan. Check its state with `show ip interface brief`.
3. **Advertise the addresses.** Start OSPF on both routers in area 0. Include the transit network and the loopback. OSPF needs about a minute. Then compare the mask on EDGE with the learned prefix on CORE: a /32, called a host route, is a route to one address.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
CORE> enable
CORE> show ip route
```

You should see: OSPF learned a route to one address.

```text
Legend: C = connected network, S = static route, O = learned through OSPF

C  10.0.0.0/30 on GigabitEthernet0/0/0 (directly connected)
O  192.0.2.7/32 via 10.0.0.1 (cost 2), out GigabitEthernet0/0/0
```

```console
CORE> ping 192.0.2.7
```

You should see: CORE reaches Loopback0.

## If a check fails

- If CORE learns no route, check that both transit ports are in area 0.

## Go further

- Set `ip ospf network point-to-point` on Loopback0 and check the learned mask again. CORE now learns a /24, so Check my work shows the host route step as not done.
