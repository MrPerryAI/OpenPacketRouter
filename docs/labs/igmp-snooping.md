# IGMP snooping

**What it shows:** A switch normally floods multicast to every port. With IGMP snooping it listens to the computers' join and leave messages and sends a group's traffic only to the ports that asked for it, and to the port that leads to the switch asking who is listening.

**The network:** PCs A, B and C on switch S (`pa`, `pb`, `pc`). S's port `pq` leads to switch Q, which is the querier. A sends to the group 239.1.1.1, B joins it, C never does. Q asks who is listening once, then waits an hour before asking again. Its short waits after a join or a leave are a second or so.

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

On **S**:

```console
S> show ip igmp snooping
S> show ip igmp snooping groups
S> show ip igmp snooping mrouter
```

- `show ip igmp snooping`: Whether snooping is on and whether there is a querier.
- `show ip igmp snooping groups`: The ports that joined each group.
- `show ip igmp snooping mrouter`: The port that leads to the querier.

The `ip igmp snooping` lines are in the running configuration, which needs privileged mode: type `enable`, then `sh run`.

On **B**, type `multicast join 239.1.1.1`. On **A**, send three datagrams with `multicast send 239.1.1.1 count 3`. Then on B, `show multicast` shows how many arrived: the count goes up by 3 (B may already show datagrams from the lab's own actions). Type `multicast leave 239.1.1.1` on B to leave the group.

To see which ports a datagram goes to, switch to **Simulation** before you send it.

## What to expect

- Before anyone joins, A's datagrams go only to `pq`.
- After B joins, they go to `pb` and `pq`; C gets nothing.
- When B leaves, the leave is flooded, Q asks about the group, and a second later `pb` is dropped from the group.

## Change something

- On C, type `multicast join 239.1.1.1`, send from A again and watch both `pb` and `pc` get it.
- On S, type `enable`, `configure terminal` and `no ip igmp snooping`, then send from A: in **Simulation** every port gets the datagrams again.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/igmp-snooping/spec.json examples/igmp-snooping/actions.json --text
```

More detail: [the example's own README](../../examples/igmp-snooping/README.md).
