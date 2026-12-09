# First configuration of a switch and a router

**Course:** ITN, Introduction to Networks. **Topic:** Basic device configuration. **Time:** about 30 minutes.

Give a new switch and router a name, protect the console and privileged mode, put a management address on each and save the configuration.

Task list:

- Install, configure, and differentiate between common network connectivity devices, including IoT and industrial devices.

## The network

A branch office has one router (BR1), one switch (SW1) and an administrator's PC (ADMIN). Nothing is configured. The PC, the switch and the router share one subnet, 192.168.1.0/24, so you can reach each device from the PC once it has an address.

| Device | Model | Role |
|---|---|---|
| BR1 | R2 | Branch router |
| SW1 | S8 | Access switch |
| ADMIN | PC | Administrator PC |

Cables:

- BR1:GigabitEthernet0/0 to SW1:GigabitEthernet0/1
- ADMIN:FastEthernet0 to SW1:FastEthernet0/1

Addressing plan:

| Device | Interface | Address | Default gateway |
|---|---|---|---|
| BR1 | GigabitEthernet0/0 | 192.168.1.1/24 |  |
| SW1 | VLAN 1 | 192.168.1.2/24 | 192.168.1.1 |
| ADMIN | FastEthernet0 | 192.168.1.10/24 | 192.168.1.1 |

## Start

In Studio, choose **First configuration of a switch and a router** in the Lab list, or open `examples/itn-01-first-config/itn-01-first-config.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/itn-01-first-config/spec.json DEVICE
```

## Tasks

1. **Name the devices.** On each console, go to privileged mode, then configuration mode, and set the hostnames to BR1 and SW1. Watch the prompt change.
   Hint: `enable`, `configure terminal`, `hostname`.
2. **Protect privileged mode.** On BR1 and SW1, set an enable secret of `class123`. Log out of privileged mode with `disable` and confirm that `enable` now asks for the secret.
3. **Protect the console line.** On BR1 and SW1, require the password `cisco123` on the console line (`line console 0`, then `password` and `login`).
4. **Hide passwords in the configuration.** Turn on password encryption on both devices so line passwords are not shown in plain text by `show running-config`.
5. **Add a login banner.** Set a message-of-the-day banner on both devices that warns that only authorised staff may log in.
6. **Address BR1 and the PC.** Give BR1's GigabitEthernet0/0 the address from the plan and bring it up. Give ADMIN its address and default gateway.
7. **Address the switch.** A switch has no routed ports. Set the two cabled ports to access mode (the switch needs VLAN support before it can have an address), give its management address to the VLAN 1 interface, bring it up, and set the default gateway so the switch can answer pings from other subnets later.
8. **Save.** Save the configuration on BR1 and SW1 so it survives a reload.

## Check your work

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
BR1> enable
BR1> show ip interface brief
```

You should see: GigabitEthernet0/0 has 192.168.1.1/24 and is up and up.

```text
Interface  Address         Method  Admin  Link  Protocol
Gi0/0      192.168.1.1/24  manual  up     up    up
Gi0/1      -               none    down   down  down
Se0/1/0    -               none    down   down  down
Se0/1/1    -               none    down   down  down
```

```console
SW1> enable
SW1> show running-config
```

You should see: The hostname, an enable secret and the banner are there, and the secret itself is not shown in plain text.

```console
BR1> show startup-config
```

You should see: The saved configuration has the hostname, so it survives a reload.

```text
hostname BR1
! hardware model R2 (fixed ports; not a command)
!
banner motd ^Authorised staff only^
service password-encryption
enable secret digest 57532c1bb37dcc8f1f9c86501590f50bcae0825fdd22a6a88605a046be7d43e3
!
interface GigabitEthernet0/0
 ip address 192.168.1.1 255.255.255.0
 no shutdown
!
interface GigabitEthernet0/1
 shutdown
!
...
```

```console
ADMIN> enable
ADMIN> ping 192.168.1.1
```

You should see: The router answers the PC.

```console
ADMIN> ping 192.168.1.2
```

You should see: The switch answers the PC.

```console
BR1> ping 192.168.1.10
```

You should see: The router reaches the PC.

## If a check fails

- A ping to the router fails: check `show ip interface brief` on BR1. An interface that is administratively down needs `no shutdown`.
- A ping to the switch fails: the VLAN 1 interface also needs `no shutdown`.

## The finished configuration

The answer for every device is in [answer.cfg](../../examples/itn-01-first-config/answer.cfg). Compare it with what you typed using `show running-config`.

## Go further

- Run `copy running-config startup-config`, then `reload`, and see which settings survive.
- Change the enable secret and look at how it appears in `show running-config`.
