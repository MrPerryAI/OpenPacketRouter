# IGMP snooping

**What it shows:** A switch normally floods multicast to every port. With IGMP snooping it listens to the hosts' join and leave messages and sends a group's traffic only to the ports that asked for it (plus the port toward the router that asks the questions).

**The network:** Hosts A, B and C on switch S (`pa`, `pb`, `pc`). S's port `pq` leads to switch Q, which acts as the querier. A sends multicast to 239.1.1.1, B joins it, C never does. The timers are short so the lab runs in seconds.

## Run it

```bash
node engine/bin/openpacketrouter.mjs run examples/igmp-snooping/spec.json examples/igmp-snooping/actions.json --text
```

`--text` prints a readable report of what every device did. Without it you get JSON with the frames on each cable.

## Try it on a device console

Open a console with `node cli/bin/opr-cli.mjs examples/igmp-snooping/spec.json DEVICE`, or use the Studio. Type `?` at any point to see what is allowed.

On **S**:

```console
S> enable
S> show ip igmp snooping
S> show running-config
```

- `enable`: Privileged mode.
- `show ip igmp snooping`: Whether snooping is on, whether a querier is known, the router ports and the member ports of each group (add `| json` for machine-readable output).
- `show running-config`: The `ip igmp snooping` lines.

## What to expect

- Before anyone joins, A's datagrams go only to `pq`.
- After B joins, they go to `pb` and `pq`; C hears nothing.
- When B leaves, the leave is flooded, Q asks about the group, and a second later `pb` is dropped from the group.

## Change something

Remove Q's `ip igmp snooping querier` (edit `querier` in the spec): with no querier on the segment S floods everything, and snooping has no effect. Add a join from C and watch both ports get the stream.

More detail for the curious: [the lab's own README](../../examples/igmp-snooping/README.md).
