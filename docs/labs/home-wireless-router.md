# Home wireless router

**What it shows:** A home router gives wired and wireless devices private addresses and shares one Internet address between them.

**The network**

```text
ISP --- WRT1 --- WRT1-LAN --- Desk
(203.0.113.1)       |
                  WRT1-AP . . . Laptop
```

In Studio a home router is three connected devices, placed together with **+ Home router**: `WRT1` (the router: WAN port, DHCP server, NAT), `WRT1-LAN` (the four LAN sockets, FastEthernet0/1 to 0/4) and `WRT1-AP` (the radio). Open `WRT1` and choose **Setup** to change its settings, as you would on a home router's web page.

Factory settings: the WAN address comes from the ISP by DHCP, the LAN is `192.168.0.1/24` with addresses `.100` to `.199` handed out, NAT is on, and the wireless network is open and named after the router. This lab changes the network to WPA2 with the passphrase `home-net-2026`.

## On a device console

```console
WRT1> show ip nat translations
WRT1> show ip dhcp binding
WRT1-AP> show wlan clients
Laptop> show wifi
```

## What to expect

- WRT1 gets `203.0.113.50` from ISP on its WAN port. Desk and Laptop get `192.168.0.100` and `192.168.0.101` from WRT1.
- Desk and Laptop can both ping ISP at `203.0.113.1`. ISP sees every request come from WRT1's WAN address.
- Laptop is not in the wired LAN: its frames reach WRT1 over the radio and WRT1-AP, then through WRT1-LAN.

## Change something

1. Open WRT1, choose **Setup**, and change the router address to `10.5.5.1/24` with DHCP addresses `10.5.5.50` to `10.5.5.80`. Save, then renew the address on Desk.
2. Change the passphrase on WRT1's Setup page. Laptop loses the network until you enter the new passphrase in its **Wireless** tool.
3. Choose **Static address** under Internet and enter an address ISP did not give you, such as `203.0.113.99/24` with gateway `203.0.113.1`. Pings still work. Enter an address in another subnet and they stop.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/home-wireless-router/spec.json examples/home-wireless-router/actions.json --text
node cli/bin/opr-cli.mjs examples/home-wireless-router/spec.json WRT1
```
