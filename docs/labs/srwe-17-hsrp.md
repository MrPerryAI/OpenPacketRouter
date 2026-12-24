# Share a default gateway with HSRP

**Course:** SRWE, Switching, Routing and Wireless Essentials. **Topic:** First-hop redundancy. **Time:** about 30 minutes.

Let a PC and a server keep one gateway address, whichever of two routers is forwarding.

Task list:

- Explain the purpose and properties of routing, including IGP vs. EGP, static vs. dynamic, next hop, interpret routing tables and how they pertain to path selection, convergence (steady state).

## The network

A dental clinic has two routers, R1 and R2, between its front-desk network and its records network. Both routers connect to a switch on each side. The PC and the server should use one gateway address on each side, so that either router can take over.

| Device | Model | Role |
|---|---|---|
| R1 | R4 | Preferred router |
| R2 | R4 | Backup router |
| SWA | S8 | Front-desk switch |
| SWB | S8 | Records switch |
| DESK | PC | Front-desk PC |
| RECORDS | SERVER | Records server |

Cables:

- DESK:FastEthernet0 to SWA:FastEthernet0/1
- R1:GigabitEthernet0/0 to SWA:FastEthernet0/2
- R2:GigabitEthernet0/0 to SWA:FastEthernet0/3
- R1:GigabitEthernet0/1 to SWB:FastEthernet0/1
- R2:GigabitEthernet0/1 to SWB:FastEthernet0/2
- RECORDS:GigabitEthernet0 to SWB:FastEthernet0/3

Addressing plan:

| Device | Interface | Address | Default gateway |
|---|---|---|---|
| R1 | Gi0/0 | 10.40.1.2/24 |  |
| R2 | Gi0/0 | 10.40.1.3/24 |  |
| R1 | Gi0/1 | 10.40.2.2/24 |  |
| R2 | Gi0/1 | 10.40.2.3/24 |  |
| Virtual gateway | Group 1 (front desk) | 10.40.1.1 |  |
| Virtual gateway | Group 2 (records) | 10.40.2.1 |  |
| DESK | Fa0 | 10.40.1.10/24 | 10.40.1.1 |
| RECORDS | Gi0 | 10.40.2.10/24 | 10.40.2.1 |

## Start

In Studio, choose **Share a default gateway with HSRP** in the Lab list, or open `examples/srwe-17-hsrp/srwe-17-hsrp.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/srwe-17-hsrp/spec.json DEVICE
```

## Tasks

1. **Address the devices.** Use the addresses in the plan on both routers, the PC and the server. Bring the router interfaces up.
2. **Create the groups.** On both routers, create HSRP group 1 on Gi0/0 with virtual address 10.40.1.1 and group 2 on Gi0/1 with 10.40.2.1.
   Hint: Use `standby 1 ip 10.40.1.1` on the interface.
3. **Choose the active router.** Give R1 priority 110 in both groups and turn on preempt in both groups on both routers, so that R1 is active whenever it is up. Leave R2 at the default priority of 100.
   Hint: `standby 1 priority 110` and `standby 1 preempt`.
4. **Read the state.** Wait about half a minute for the election. On R1, show the groups and confirm which router is active. Then ping the server from the PC.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
R1> enable
R1> show standby brief
```

You should see: R1 is active in both groups.

```text
Interface           Grp  Pri  P  State   Active  Standby    Virtual IP
GigabitEthernet0/0  1    110  P  Active  local   10.40.1.3  10.40.1.1
GigabitEthernet0/1  2    110  P  Active  local   10.40.2.3  10.40.2.1
```

```console
R2> enable
R2> show standby brief
```

You should see: R2 is the standby router and R1 is active.

```text
Interface           Grp  Pri  P  State    Active     Standby  Virtual IP
GigabitEthernet0/0  1    100  P  Standby  10.40.1.2  local    10.40.1.1
GigabitEthernet0/1  2    100  P  Standby  10.40.2.2  local    10.40.2.1
```

```console
DESK> enable
DESK> ping 10.40.1.1
```

You should see: The PC reaches the virtual gateway address.

```console
DESK> ping 10.40.2.10
```

You should see: The PC reaches the server through the virtual gateway.

## If a check fails

- If both routers say Active, check that the group number and the virtual address are the same on both.
- If a router stays in Speak or Listen, wait longer: the election takes about half a minute.
- If the PC cannot reach the server, check the default gateway on both end devices.

## Go further

- Shut down Gi0/0 on R1 and wait for the hold time. Find out which router is active and whether the ping still works. Check whether the router handling replies still has a path back. Restore Gi0/0 before continuing.
- Add `standby 1 track g0/1 20` on R1, shut down R1 Gi0/1, and watch the priority drop.
