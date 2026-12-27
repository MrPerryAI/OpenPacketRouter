# Detect a port scan

**Course:** NET, Computer Networking task list. **Topic:** Intrusion detection. **Time:** about 25 minutes.

See what a port scan looks like from both sides: the scanner's list of open and filtered ports, and the firewall's alert.

Task list:

- Configure hardware and software security devices, such as network-based firewall, host-based firewall, DMZ, IDS, IPS, VPN concentrator.
- Identify the functions of specialized network devices, such as multilayer switch, content switch, IDS/IPS, load balancer, multifunction network devices, DNS server, bandwidth shaper, proxy server, CSU/DSU.
- Use network scanners, such as packet sniffers, intrusion detection software, Intrusion prevention software, and port scanners.
- Implement features of a network firewall, such as application layer vs. network layer, stateful vs. stateless, scanning services, content filtering, signature identification, zones.

## The network

A web server sits in a DMZ behind a firewall. The firewall permits a wide range of ports to it, more than the server needs. A host on the internet will scan that range. The firewall's detector counts how many different ports one source tries in a few seconds and raises an alert when the count is too high.

| Device | Model | Role |
|---|---|---|
| FW | FW | Firewall |
| SCANNER | PC | Host on the internet |
| WEB | SERVER | Web server in the DMZ |

Cables:

- SCANNER:FastEthernet0 to FW:GigabitEthernet0/1
- WEB:GigabitEthernet0 to FW:GigabitEthernet0/2

Addressing plan:

| Device | Interface | Address | Default gateway | Zone |
|---|---|---|---|---|
| FW | Gi0/1 | 198.51.100.1/24 |  | outside |
| FW | Gi0/2 | 10.60.2.1/24 |  | dmz |
| SCANNER | Fa0 | 198.51.100.50/24 | 198.51.100.1 |  |
| WEB | Gi0 | 10.60.2.10/24 | 10.60.2.1 |  |

## Start

In Studio, choose **Detect a port scan** in the Lab list. Every device is cabled. Nothing is configured except the name of FW.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-12-detect-port-scan/spec.json DEVICE
```

## Tasks

1. **Set up the firewall and the server.** Address the devices from the plan. Put Gi0/1 in zone outside and Gi0/2 in zone dmz. On WEB start a web service on port 80 and an echo service on port 22. Permit TCP from outside to the web server's ports 20 to 90.
   Hint: On FW, in configuration mode: `policy outside to dmz permit tcp any 10.60.2.10:20-90`. Type ? after a word to see what can follow.
2. **Turn on the detector.** On FW turn on the intrusion detector and set it to raise an alert when one source tries 8 different ports of a host within the default 10 seconds.
   Hint: `ids`, then `ids threshold 8`.
3. **Scan the server.** On SCANNER, scan ports 20 to 90 of the web server and read the result. Open ports accepted a connection, closed ports refused it and filtered ports gave no answer.
   Hint: `portscan 10.60.2.10 20-90`.
4. **Read the alert.** On FW show the alerts. Find the source, the target and how many ports the detector had counted when it fired.
5. **Scan a port the policy does not permit.** Scan port 443 and compare it with the closed ports in the first scan. A refused port answers; a port the firewall drops does not.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
FW> enable
FW> show ids alerts
```

You should see: The detector is on and has seen nothing yet.

```text
Detector on: 8 different ports or hosts within 10 s raises an alert; mode alert
No alerts
```

```console
SCANNER> enable
SCANNER> portscan 10.60.2.10 20-90
```

You should see: Ports 22 and 80 are open and every other port from 20 to 90 is closed.

```text
Scan of 10.60.2.10: 71 ports tried
open     22,80
closed   20-21,23-79,81-90
```

```console
FW> show ids alerts
```

You should see: The firewall raised a port-scan alert against 198.51.100.50 when it had counted 8 ports. Your time will differ: it is the network's clock when the scan ran.

```text
Detector on: 8 different ports or hosts within 10 s raises an alert; mode alert
Time  Kind       Source         Target      Count  Action
3.0s  port-scan  198.51.100.50  10.60.2.10  8      alert
```

```console
SCANNER> portscan 10.60.2.10 443
```

You should see: Port 443 is not permitted by the policy, so the firewall drops the connection and the scanner hears nothing.

```text
Scan of 10.60.2.10: 1 port tried
filtered 443
Nothing answered: a firewall or a missing route is dropping the connections.
```

```console
SCANNER> ping 10.60.2.10
```

You should see: The policy permits only TCP, so a ping to the web server gets no answer.

## If a check fails

- If no alert appears, check that `ids` is on and the threshold is not higher than the number of ports scanned.
- If every port is filtered, check the outside to dmz policy and the zone of both firewall ports.

## Go further

- Run `ids mode block` on FW, scan again and then scan once more: after the alert the firewall drops everything from the scanner for a minute. `clear ids alerts` releases it.
