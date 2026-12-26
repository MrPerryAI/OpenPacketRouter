# Document a network from CDP

**Course:** NET, Computer Networking task list. **Topic:** Network documentation. **Time:** about 30 minutes.

Use CDP to list every link with its ports and addresses, then draw the two sites and label the links on the map.

Task list:

- Prepare physical and logical network diagrams, baselines, policies, procedures, and configurations and regulations.
- Evaluate the network based on configuration management documentation, such as wiring schematics; physical and logical network diagrams; baselines; policies, procedures, and configurations to network devices and infrastructure; and job logs.
- Identify common physical network topologies.

## The network

You have taken over a small two-site network and nobody left a diagram. The routers already have their names and addresses. Head office has the router HQ and a switch; the branch has the router BRANCH and a switch. Find out which port leads where, and leave a diagram the next technician can trust.

| Device | Model | Role |
|---|---|---|
| HQ | R2 | Head office router |
| BRANCH | R2 | Branch router |
| SW1 | S8 | A switch |
| SW2 | S8 | A switch |

Cables:

- HQ:GigabitEthernet0/0 to SW1:GigabitEthernet0/1
- HQ:GigabitEthernet0/1 to BRANCH:GigabitEthernet0/0
- BRANCH:GigabitEthernet0/1 to SW2:GigabitEthernet0/1

## Start

In Studio, choose **Document a network from CDP** in the Lab list, or open `examples/net-17-document-a-network/net-17-document-a-network.opr` with Open project. Every device is cabled and configured, but the network has faults you must find.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-17-document-a-network/spec.json DEVICE
```

## Tasks

1. **Make discovery work.** Run `show cdp neighbors` on HQ and BRANCH. Turn CDP on wherever it is off (`cdp run`). On each router, check the ports with `show ip interface brief` and turn on any port that should be in use.
2. **Collect the facts.** On HQ and BRANCH, run `show cdp neighbors` and `show cdp neighbors detail`. For each link write down both device names, both ports and the addresses.
3. **Draw the sites.** Use + Box above the map (on a phone, inside Add device) to draw one box around each site, label it, and give the two sites different colors. Drag a box by its edge or label, and resize it from its bottom right corner.
4. **Label the links.** Use + Note to write beside each link its two ports and its subnet. Save the project, so the diagram travels with the network.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
HQ> enable
HQ> show cdp neighbors
```

You should see: HQ lists SW1 and BRANCH with the local and remote port of each.

```text
Capability codes: R = router, S = switch, H = host, P = phone
Device ID  Local interface  Holdtime  Capability  Platform          Port ID
SW1        Gi0/0            130       S           S8 access switch  GigabitEthernet0/1
BRANCH     Gi0/1            130       R           R2 branch router  GigabitEthernet0/0
```

```console
BRANCH> enable
BRANCH> show cdp neighbors
```

You should see: BRANCH lists HQ and SW2.

```text
Capability codes: R = router, S = switch, H = host, P = phone
Device ID  Local interface  Holdtime  Capability  Platform          Port ID
HQ         Gi0/0            130       R           R2 branch router  GigabitEthernet0/1
SW2        Gi0/1            130       S           S8 access switch  GigabitEthernet0/1
```

```console
HQ> show cdp neighbors detail
```

You should see: The detail view gives BRANCH's address on the link between the routers.

```text
-------------------------
Device ID: SW1
Entry address: none
Platform: S8 access switch, Capabilities: Switch
Interface: Gi0/0, Port ID (outgoing port): GigabitEthernet0/1
Holdtime: 130 seconds
Version:
OpenPacketRouter switch
advertisement version: 2
Native VLAN: 1
Duplex: full
-------------------------
Device ID: BRANCH
Entry address: 10.71.0.2
...
```

## If a check fails

- A neighbor is missing: check that CDP is on at both ends and that the port is up. A new neighbor can take up to a minute to appear; use +60 s below the map.

## Go further

- Unplug one cable and see how long the old entry stays in the neighbor table. What does that mean for a diagram made from it?
