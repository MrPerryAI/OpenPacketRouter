# Map direct neighbours with CDP and LLDP

**Course:** SRWE, Switching, Routing and Wireless Essentials. **Topic:** Device discovery. **Time:** about 15 minutes.

Map a router's two Ethernet links and compare CDP and LLDP on the router-to-router link.

Task list:

- Identify common physical network topologies.
- Prepare physical and logical network diagrams, baselines, policies, procedures, and configurations and regulations.

## The network

A museum technician is checking a replacement router against the patch schedule. EDGE is cabled to SW1 on one port and to WAN on the other. The technician needs to confirm the neighbour and remote port on each link.

| Device | Model | Role |
|---|---|---|
| EDGE | R2 | Museum edge router |
| WAN | R2 | Upstream router |
| SW1 | S8 | Access switch |

Cables:

- EDGE:GigabitEthernet0/0 to SW1:GigabitEthernet0/1
- EDGE:GigabitEthernet0/1 to WAN:GigabitEthernet0/0

Addressing plan:

| Device | Interface | Address |
|---|---|---|
| EDGE | Gi0/1 | 10.29.0.1/30 |
| WAN | Gi0/0 | 10.29.0.2/30 |

## Start

In Studio, choose **Map direct neighbours with CDP and LLDP** in the Lab list, or open `examples/srwe-09-cdp-lldp/srwe-09-cdp-lldp.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/srwe-09-cdp-lldp/spec.json DEVICE
```

## Tasks

1. **Identify the devices.** Set the three hostnames to match the device labels. Bring up EDGE Gi0/0 and Gi0/1 and WAN Gi0/0. Address the router-to-router link from the plan.
2. **Map both cables with CDP.** Enable CDP globally on all three devices. On EDGE, use `show cdp neighbors` to record the local port, neighbour name and remote port for both links.
3. **Compare LLDP on the router link.** Enable LLDP globally on EDGE and WAN and compare their neighbour tables. Use both protocols to identify WAN's port, then ping its address from EDGE.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
EDGE> enable
EDGE> ping 10.29.0.2
```

You should see: EDGE reaches the upstream router.

```console
EDGE> show cdp neighbors
```

You should see: CDP lists SW1 on EDGE Gi0/0 and WAN on EDGE Gi0/1, with their remote ports.

```text
Capability codes: R = router, S = switch, H = host, P = phone
Device ID  Local interface  Holdtime  Capability  Platform          Port ID
SW1        Gi0/0            125       S           S8 access switch  GigabitEthernet0/1
WAN        Gi0/1            125       R           R2 branch router  GigabitEthernet0/0
```

```console
EDGE> show lldp neighbors
```

You should see: LLDP lists WAN on EDGE Gi0/1 and shows the remote port under Neighbor port.

```text
Interface           Neighbor  Neighbor port       Port ID            Capabilities  TTL
GigabitEthernet0/1  WAN       GigabitEthernet0/0  02:00:00:00:00:03  router        120
```

```console
WAN> enable
WAN> show lldp neighbors
```

You should see: WAN hears EDGE on Gi0/0 and sees EDGE Gi0/1 as the remote port.

```text
Interface           Neighbor  Neighbor port       Port ID            Capabilities  TTL
GigabitEthernet0/0  EDGE      GigabitEthernet0/1  02:00:00:00:00:02  router        120
```

## If a check fails

- If a neighbour is missing, check that the link is up and the protocol is enabled at both ends. CDP sends every 60 seconds and LLDP every 30, so allow up to a minute after a change.

## Go further

- Turn CDP off on EDGE Gi0/1 with `no cdp enable`. EDGE drops WAN from its CDP table at once and keeps SW1. Look at WAN again after three minutes, when its CDP entry for EDGE has expired. The LLDP tables do not change.
