# Wireless with WPA2 and DHCP

**What it shows:** Two stations join the same wireless network. Laptop completes the WPA2 handshake and gets an address. Guest uses the wrong passphrase and stays disconnected.

**The network**

```text
Server (10.20.0.1) — Ethernet — AP1 · · · Laptop
                                   · · · Guest
```

AP1 advertises **Classroom Wi-Fi** on channel 6. Server offers addresses from `10.20.0.100` through `10.20.0.110`.

## On a device console

Open **CLI** on AP1, Laptop or Guest.

```console
AP1> show wlan
AP1> show wlan clients
Laptop> show wifi
Guest> show wifi
```

## What to expect

- In **Simulation**, select **802.11** in the frame filters. Find a Beacon, then follow Laptop's Probe Response, Authentication and Association Response.
- Follow Laptop's four EAPOL-Key messages. Its DHCP Discover goes over the radio to AP1, then over Ethernet to Server.
- Guest sends EAPOL-Key message 2 but AP1 does not proceed to message 3. After the retries, find **Deauthentication (reason 15)**. Guest has no DHCP address and cannot ping Server.

## Change something

1. Open Guest's **Desktop → Wireless**. Select **Classroom Wi-Fi**, enter `classroom-26` and choose **Connect**.
2. Let the clock advance. Check that Guest now gets an address and can ping `10.20.0.1`.
3. Select AP1 on the map to see its range. Move Guest outside the circle and check its connection state. Move Guest back and watch it join again.

## Run it from a terminal

```bash
node engine/bin/openpacketrouter.mjs run examples/wifi-wpa2/spec.json examples/wifi-wpa2/actions.json --text
node cli/bin/opr-cli.mjs examples/wifi-wpa2/spec.json AP1
```
