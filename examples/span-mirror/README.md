# Port mirroring (SPAN)

One switch SW with hosts A, B, C on `p1`-`p3` and a monitoring host M on `p4`. Session 1 copies every frame that A's port `p1` receives or sends out of `p4` (`monitor session 1 source interface p1 both`, `monitor session 1 destination interface p4`). The copy is for a sniffer: M is not addressed, it simply hears the copies.

```bash
node engine/bin/openpacketrouter.mjs run examples/span-mirror/spec.json examples/span-mirror/actions.json --text
```

| Step | What happens | Why |
|---|---|---|
| ping B → C | works; M gets one frame (the ARP request) | the pings never touch `p1`; only the broadcast ARP request floods to it |
| ping A → B | works; M gets every frame A sends or receives | everything on `p1` is copied to `p4` |

On SW: `show monitor` (add `| json`) lists each session's destination and sources.
