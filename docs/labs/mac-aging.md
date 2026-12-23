# MAC address aging

**What it shows:** A switch forgets a host that has been silent for the aging time, and floods traffic to it until it learns again.

**The network:** A and B are on SW1, C is on SW2, and SW1 and SW2 are cabled together. SW1 forgets after 5 s; SW2 after 12 s.

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

On **SW1**:

```console
SW1> enable
SW1> show mac address-table
```

- `enable`: Privileged mode.
- `show mac address-table`: Each learned address, its port and age (empty until frames have passed).

## What to expect

- After the first ping both switches know A and C. About 5 seconds later C checks A's address with an ARP request addressed to A alone (SW1 has just forgotten A, so B gets a copy too), and both switches learn from it. After a 12 second wait SW1's table is empty but SW2's still lists them.
- The second ping is flooded by SW1, so bystander B also receives a copy. SW2, which still remembers, sends it only toward C.

## Change something

Set SW1's aging time to 20 with `mac address-table aging-time 20` in configuration mode: now SW1 still remembers after the wait.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/mac-aging/spec.json examples/mac-aging/actions.json --text
```

`--text` prints a readable report of what every device did. Without it you get JSON with the frames on each cable.

Developer notes are in [the lab's own README](../../examples/mac-aging/README.md).

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs examples/mac-aging/spec.json DEVICE
```
