# Secure an access port with sticky MAC learning

**Course:** SRWE, Switching, Routing and Wireless Essentials. **Topic:** Switch security. **Time:** about 25 minutes.

Observe a port-security shutdown and restore service after removing the extra device.

Task list:

- Evaluate issues that affect device security, such as physical security and network access.
- Explain the advanced features of a switch, such as PoE, spanning tree, VLAN, trunking, port mirroring, port authentication.
- Configure network access security, such as access control lists, filtering, and VPN tunneling and encryption.

## The network

A stockroom has a small desk switch cabled to the building access switch. STOCK and an extra PC named EXTRA are cabled to the desk switch, and a file server is on the building switch. Only STOCK should use the desk uplink.

| Device | Model | Role |
|---|---|---|
| SW1 | S8 | Building access switch |
| DESKSW | S8 | Desk switch |
| STOCK | PC | Authorised PC |
| EXTRA | PC | Unauthorised PC |
| FILES | SERVER | File server |

Cables:

- SW1:FastEthernet0/8 to DESKSW:FastEthernet0/8
- STOCK:FastEthernet0 to DESKSW:FastEthernet0/1
- EXTRA:FastEthernet0 to DESKSW:FastEthernet0/2
- FILES:GigabitEthernet0 to SW1:GigabitEthernet0/1

Addressing plan:

| Device | Interface | Address |
|---|---|---|
| FILES | Gi0 | 10.33.0.10/24 |
| STOCK | Fa0 | 10.33.0.11/24 |
| EXTRA | Fa0 | 10.33.0.12/24 |

## Start

In Studio, choose **Secure an access port with sticky MAC learning** in the Lab list, or open `examples/srwe-13-port-security/srwe-13-port-security.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/srwe-13-port-security/spec.json DEVICE
```

## Tasks

1. **Prepare the access link.** Set the cabled ports on both switches to access mode in VLAN 1 and disable CDP on DESKSW so the secured uplink sees the test PCs' traffic. Give the server and PCs their addresses from the plan with no gateways.
2. **Learn the authorised address.** On SW1 Fa0/8, enable port security with maximum 1, sticky learning and shutdown on violation. Ping FILES from STOCK first, then look for STOCK's sticky entry in `show port-security address`.
3. **Observe the violation.** Ping FILES from EXTRA. Check `show port-security` and the err-disabled port list on SW1 before recovering the port.
4. **Recover the port.** After the checks, shut down DESKSW Fa0/2 to isolate EXTRA. Shut down and re-enable SW1 Fa0/8, then confirm that STOCK can reach FILES again.

## Check your work

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
SW1> enable
SW1> show port-security
```

You should see: SW1 reports a shutdown-mode violation on Fa0/8.

```text
Port   Max  Secured  Violations  Action    State
Fa0/8  1    1        1           shutdown  secure-shutdown
1 port with port security on. Secured addresses never age (aging is not modelled).
```

```console
SW1> show port-security address
```

You should see: The secured address on Fa0/8 was learned as sticky.

```text
VLAN  MAC address        Type    Port
1     02:00:00:00:00:15  sticky  Fa0/8
```

```console
SW1> show interfaces status err-disabled
```

You should see: Fa0/8 is err-disabled because of a port-security violation.

```text
Port   Name  Status        Reason             Recovers in
Fa0/8        err-disabled  psecure-violation  manual
```

```console
STOCK> enable
STOCK> ping 10.33.0.10
```

You should see: The shutdown also interrupts the authorised PC.

## If a check fails

- If the first ping causes a violation, check which address was learned and make sure STOCK sends the first test traffic.

## The finished configuration

The answer for every device is in [answer.cfg](../../examples/srwe-13-port-security/answer.cfg). Compare it with what you typed using `show running-config`.

## Go further

- After recovery, try restrict mode, re-enable DESKSW Fa0/2 and compare both PCs' pings and the violation counter.
