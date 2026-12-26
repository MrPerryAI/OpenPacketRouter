# IGMP snooping

Hosts A, B and C hang off the snooping switch S (ports `pa`, `pb`, `pc`). S's port `pq` leads to a second switch Q that is the **querier** (`ip igmp snooping querier`): it asks "who wants multicast?" so that S can learn which ports have members. The timers are short on purpose (`ip igmp snooping querier max-response-time 1`, `ip igmp snooping last-member-query-interval 1000`, and so on) so the lab runs in seconds.

```bash
node engine/bin/openpacketrouter.mjs run examples/igmp-snooping/spec.json examples/igmp-snooping/actions.json --text
```

| Step | What happens | Why |
|---|---|---|
| wait 3 s | Q sends a general query; S marks `pq` a router port | after the query's response time S knows a querier exists, so it stops flooding multicast |
| A sends to 239.1.1.1 | only `pq` gets the three datagrams | nobody joined: an unknown group goes to router ports only |
| B joins | two reports go to `pq` only | reports are for the router, not for the other hosts |
| A sends again | `pb` and `pq` get them; C hears nothing | S now lists the group on `pb` |
| B leaves | the leave is flooded; Q answers with a group-specific query; a second later S forgets `pb` | the query shortens the member's timer to its response time |
| A sends again | back to `pq` only | no members left |

On S: `show ip igmp snooping groups` shows each group's member ports and `show ip igmp snooping mrouter` the router port (add `| json` for machine-readable output). `validate/igmp` compares the engine with real Linux bridges (`mcast_snooping`, `mcast_querier`) frame for frame.
