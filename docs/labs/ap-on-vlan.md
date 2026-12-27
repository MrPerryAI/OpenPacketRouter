# Access point on a VLAN

**What it shows:** An access point carries one wireless network on its own VLAN. Wireless clients get an address from that VLAN's DHCP pool and reach the wired VLAN only through the router.

**The network**

```text
R --trunk-- SW1 --trunk-- AP1 . . . Laptop
             |
            Desk
```

Desk is on VLAN 10. Laptop uses the Staff network, which AP1 puts on VLAN 20.

R has subinterfaces `eth0.10` (`10.0.10.1/24`) and `eth0.20` (`10.0.20.1/24`), each with a DHCP pool. SW1's ports to R and AP1 are trunks for VLANs 10 and 20. AP1's wired port sends the Staff traffic tagged with VLAN 20.

## On a device console

```console
AP1> show wlan
SW1> show vlan
Laptop> show wifi
R> show ip dhcp binding
```

## What to expect

- Laptop joins **Staff** and gets an address in `10.0.20.0/24`. Desk gets one in `10.0.10.0/24`.
- In **Simulation**, find Laptop's DHCP Discover. It leaves the radio untagged, and AP1 adds **VLAN 20** on its Ethernet port.
- Laptop pings Desk's network (`10.0.10.1`) through R, because the two VLANs are different subnets.

## Change something

1. On AP1, open **Wireless** and change the VLAN to 10. Laptop reconnects, then gets an address in `10.0.10.0/24` instead.
2. Set the VLAN on AP1 back to 20. Then remove VLAN 20 from SW1's trunk to AP1: on `p2`, `switchport trunk allowed vlan 10`. Laptop stays associated and keeps its address, but its pings stop and `ipconfig /renew` fails, because the switch drops its tagged frames.
3. Allow VLAN 20 on the trunk again (`switchport trunk allowed vlan 10,20`), then clear the VLAN field on AP1. The wireless frames now travel untagged on the trunk's native VLAN 1, where R has no pool.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/ap-on-vlan/spec.json examples/ap-on-vlan/actions.json --text
node cli/bin/opr-cli.mjs examples/ap-on-vlan/spec.json AP1
```
