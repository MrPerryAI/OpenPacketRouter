# Loopbacks and course routers

In Studio, choose **R4321 (course)** in the Router menu. Connect G0/0/0 to a new S2960 and the first cable uses G0/1. The switch also has G0/2 and 24 Fast Ethernet ports. R4331 adds a fiber port at G0/0/2. Both routers include a simulated two-port serial module with S0/1/0 and S0/1/1.

The port counts follow the [Cisco 4000 Family data sheet, technical specifications](https://www.cisco.com/c/en/us/products/collateral/routers/4000-series-integrated-services-routers-isr/data_sheet-c78-732542.html) and the [Catalyst 2960 hardware guide, 2960-24TT](https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst2960/hardware/installation/guide/2960_hg/higover.html). Shared copper and SFP jacks count as one interface. The simulator uses copper on shared jacks and assumes the serial module is installed.

## Give a router a stable address

Open **Config → Loopbacks** on a router or multilayer switch, or enter these commands in configuration mode.

```
interface loopback 0
 ip address 192.0.2.7 255.255.255.255
 ipv6 address 2001:db8::7/128
end
show ip interface brief
```

A loopback stays up without a cable. Other devices still need a route to it. Configure the loopback before starting routing protocols. An explicit router ID takes priority over the highest active IPv4 loopback address.

OSPF normally advertises one address. To advertise its whole IPv4 subnet use `ip ospf network point-to-point` under the loopback. Try the [loopback lab](labs/ensa-17-loopbacks.md).

Use `ping 192.0.2.8 source Lo0` to test the return route. A router can use `tunnel source Lo0`, `neighbor 192.0.2.8 update-source Lo0` in BGP, or `ip nat inside source list 1 interface Lo0 overload` with a configured access list and inside and outside ports. For BGP or a tunnel, make sure both endpoints can already reach each other.

To remove the address and interface together, enter `no interface loopback 0` in configuration mode.
