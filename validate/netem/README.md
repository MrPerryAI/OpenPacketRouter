# Link delay and loss vs Linux `tc netem`

Checks the engine's per-cable delay and deterministic loss against `tc qdisc ... netem`.

## Run it

There is no `run.sh` target name for this one; run it through the generic form:

```
validate/docker/run.sh -- python3 validate/netem/run_kernel_netem.py
```

CI step: **Link delay and loss vs Linux tc netem (RTTs, frames, drops)**. Needs root, `unshare`, iproute2 (`tc`); without them the script prints a message and exits 0 locally, but fails in CI (`GITHUB_ACTIONS` set).

## How Linux is configured

On every cable end: `tc qdisc replace dev IF root netem delay Dms` plus, when the spec gives that end a loss model, `loss gemodel toBad toGood inBad inGood` with every probability 0% or 100%. Linux's loss is random in general; a Gilbert-Elliott model whose four probabilities are all 0% or 100% is a fixed pattern, so the engine accepts exactly those models (see `LossModel` in `engine/src/link.js`).

## Cases

| Spec | What it does |
|---|---|
| `delay` | Cables of 5 ms and 10 ms; ping A→B and B→A |
| `loss` | A's cable has the fixed pattern toBad 1, toGood 1, inBad 1, inGood 0; C's has toBad 0, toGood 0, inBad 0, inGood 1 (see the spec for what each drops). UDP bursts of 10 and 3 frames from A, then pings A→C and B→A |

## Compared, per action

- The result.
- Frames sent on every cable direction.
- Frames each cable end's netem qdisc dropped.
- For successful pings, the round-trip time to the millisecond: the kernel adds a little processing time, so its RTT is truncated to whole ms and must equal the engine's (the engine's delays are whole ms). A missing RTT on either side fails.

## Not compared

- Random loss, correlated or non-deterministic loss models, jitter, duplication, reordering, corruption: the engine does not model them.
- Sub-millisecond timing.
- Delay interaction with `tbf` shaping (see `validate/links`).

Output: `results.md` and `mismatches.json` here.
