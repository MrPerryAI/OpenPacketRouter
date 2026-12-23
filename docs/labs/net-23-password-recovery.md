# Recover a router whose passwords are lost

**Course:** NET, Computer Networking task list. **Topic:** Password recovery. **Time:** about 25 minutes.

Set new passwords on R1 without losing its configuration.

Task list:

- Troubleshoot and resolve common WAN issues, such as loss of connectivity, DNS, router configurations, and default gateways.
- Implement network troubleshooting methodologies.

## The network

The person who set up R1 has left, and nobody wrote down its passwords. R1 still routes between the office PC and the file server, so its configuration must be kept. You have the router in front of you: you can use its console and its power switch.

| Device | Model | Role |
|---|---|---|
| R1 | R2 | Router with lost passwords |
| PC | PC | Office PC |
| SRV | SERVER | File server |

Cables:

- PC:FastEthernet0 to R1:GigabitEthernet0/0
- SRV:GigabitEthernet0 to R1:GigabitEthernet0/1

Addressing plan:

| Device | Interface | IPv4 address | Gateway |
|---|---|---|---|
| R1 | Gi0/0 | 10.23.1.1/24 |  |
| R1 | Gi0/1 | 10.23.2.1/24 |  |
| PC | Fa0 | 10.23.1.10/24 | 10.23.1.1 |
| SRV | Gi0 | 10.23.2.10/24 | 10.23.2.1 |

## Start

In Studio, choose **Recover a router whose passwords are lost** in the Lab list, or open `examples/net-23-password-recovery/net-23-password-recovery.opr` with Open project. Every device is cabled and configured, but the network has faults you must find.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-23-password-recovery/spec.json DEVICE
```

## Tasks

1. **See the problem.** Open the console of R1. It asks for a password that you do not have. From PC, ping 10.23.2.10: the router is still doing its job, so erasing it is not an answer.
2. **Interrupt the start.** At the R1 console type `power off`, then `power on` (at a `Password:` prompt your typing is hidden; the power button on the Physical tab does the same). While R1 is starting, type `break` before anything else. The prompt changes to `rommon 1 >`, the boot monitor.
   Hint: If the console says the session is closed, press Enter first. If R1 asks for a password again, the start was not interrupted: turn it off and on once more.
3. **Start without the saved configuration.** Type `confreg 0x2142`, then `reset`. R1 starts as if it were new and asks whether to run the guided first-time setup: answer `no`.
   Hint: 0x2142 tells the router to skip its saved configuration. The configuration is not erased.
4. **Bring the configuration back.** Type `enable` (no password is needed now), then `copy startup-config running-config`. The name R1 returns in the prompt, and `show ip interface brief` shows the addresses again.
   Hint: Copy in this direction. Saving now would replace the saved configuration with an empty one.
5. **Set new passwords.** In configuration mode set a new `enable secret`, and on `line console 0` a new `password` with `login`. Choose your own and remember them.
6. **Put the register back and save.** In configuration mode type `config-register 0x2102`. Return to privileged mode, check `show version`, and type `write memory`.
   Hint: Without 0x2102, R1 would skip its saved configuration every time it starts.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
R1> enable
R1> show ip interface brief
```

You should see: Both of R1's addresses are back and its ports are up.

```text
Interface  Address       Method  Admin  Link  Protocol
Gi0/0      10.23.1.1/24  manual  up     up    up
Gi0/1      10.23.2.1/24  manual  up     up    up
Se0/1/0    -             none    down   down  down
Se0/1/1    -             none    down   down  down
```

```console
R1> ping 10.23.2.10
```

You should see: R1 reaches the file server.

```console
R1> show version
```

You should see: The last line shows that 0x2102 is used from the next start (or is in use, after a reload).

```console
R1> show startup-config
```

You should see: The saved configuration has R1's settings and only your new passwords.

## If a check fails

- If `break` is refused or R1 asks for a password again, something was typed before `break`. Turn R1 off and on and type `break` first.
- If R1 has no addresses after `enable`, run `copy startup-config running-config`.
- If R1 starts empty after a later reload, the register is still 0x2142: copy the configuration back, set `config-register 0x2102` and save.
- A switch is recovered the same way with other commands: in its boot monitor, `flash_init`, `rename flash:config.text flash:config.old`, `boot`, and later `rename flash:config.old flash:config.text`.

## Go further

- Run `reload` and sign in with your new passwords.
- While the console is locked, the map and the Config tab still show R1's addresses, and a downloaded network file holds the console password as readable text. Say what a real router would protect differently.
- Say why anyone who can reach a router's console and power switch can take it over, and what that means for where routers are kept.
