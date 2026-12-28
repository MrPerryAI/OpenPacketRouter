# Access lists on a router

**What it shows:** Filtering traffic with ordered permit/deny rules on an interface, and what a denied sender is told.

**The network:** A (10.1.0.10) reaches server S (10.2.0.10) through R. R has lists FROM-LAN (in on eth0), TO-SERVERS (out on eth1) and TO-LAN (out on eth0).

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

On **R**:

```console
R> enable
R# show access-lists
```

- `enable`: Privileged mode.
- `show access-lists`: Every list, its rules in order, where it is applied and the implicit deny at the end.

On **A**:

```console
A> ping 10.2.0.10
```

- `ping 10.2.0.10`: Allowed: works.

## What to expect

- Ping and DNS pass. UDP to port 9000 is allowed in but refused by TO-SERVERS, so R answers `administratively prohibited`. Traffic matching no rule is dropped by the implicit deny at the end, and R answers that with `administratively prohibited` too (UDP to port 5000, a ping to R at 10.1.0.1). A refused TCP connection fails at once.
- UDP to port 8000 passes both lists, but the server's "port unreachable" reply cannot come back through TO-LAN, so the client just times out.

## Change something

Use `ip access-list` in R’s CLI to change one rule. Send the same traffic again and compare which packets reach S.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/acl-lab/spec.json examples/acl-lab/actions.json --text
```

`--text` prints a readable report of what every device did. Without it you get JSON with the frames on each cable.

Developer notes are in [the lab's own README](../../examples/acl-lab/README.md).

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs examples/acl-lab/spec.json DEVICE
```
