# Home wireless router

**What it shows:** A home router gives wired and wireless devices private addresses and shares one Internet address between them.

**The network**

```text
ISP --- Internet [WRT1] LAN1 --- Desk
                    . . . Laptop (wireless)
```

WRT1 is one device, like a home router: an Internet socket, four LAN sockets (LAN1 to LAN4) and a radio. Add one with **+ Home router**. Open WRT1 and choose **Setup** to change its settings, as you would on a home router's web page. Choose **Physical** to see which sockets are connected and which stations are on the radio.

Factory settings: the Internet address comes from the ISP by DHCP, the local network is `192.168.0.1/24` with addresses `.100` to `.199` handed out, NAT is on, and the wireless network is open and named after the router. This lab changes the network to WPA2 with the passphrase `home-net-2026`.

## On a device console

```console
WRT1> show ip nat translations
WRT1> show ip dhcp binding
Laptop> show wifi
```

## What to expect

- WRT1 gets `203.0.113.50` from ISP on its WAN port. Desk and Laptop get `192.168.0.100` and `192.168.0.101` from WRT1.
- Desk and Laptop can both ping ISP at `203.0.113.1`. ISP sees every request come from WRT1's WAN address.
- Laptop joins the same LAN as Desk. Its frames reach WRT1 by radio and leave through a LAN socket when they go to Desk.

## Change something

1. Open WRT1, choose **Setup**, and change the router address to `10.5.5.1/24` with DHCP addresses `10.5.5.50` to `10.5.5.80`. Save, then renew the address on Desk.
2. Change the passphrase on WRT1's Setup page. Laptop loses the network until you enter the new passphrase in its **Wireless** tool.
3. Choose **Static address** under Internet and enter an address ISP did not give you, such as `203.0.113.99/24` with gateway `203.0.113.1`. Pings still work. Enter an address in another subnet and they stop.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/home-wireless-router/spec.json examples/home-wireless-router/actions.json --text
node cli/bin/opr-cli.mjs examples/home-wireless-router/spec.json WRT1
```
