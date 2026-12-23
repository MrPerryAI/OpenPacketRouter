# Protect an office server with two firewalls

**Course:** NET, Computer Networking task list. **Topic:** Firewalls and intrusion prevention. **Time:** about 40 minutes.

Let each person reach only the service they need on the office server, and shut out a computer that scans it.

Task list:

- Configure hardware and software security devices, such as network-based firewall, host-based firewall, DMZ, IDS, IPS, VPN concentrator.
- Implement features of a network firewall, such as application layer vs. network layer, stateful vs. stateless, scanning services, content filtering, signature identification, zones.

## The network

An insurance office keeps one server, SERVER. It shows the office's public web page, holds files that only the administrator's computer, ADMIN, moves by FTP, and still runs an old test service (port 7) that nobody needs. The other staff use STAFF. The firewall FW stands between the office and the internet, where OUTSIDE is some stranger's computer. At present FW lets everything from the internet in, and SERVER accepts anything from anyone.

| Device | Model | Role |
|---|---|---|
| FW | FW | Network firewall |
| SW1 | S8 | Office switch |
| SERVER | SERVER | Office server |
| ADMIN | PC | Administrator's computer |
| STAFF | PC | Staff computer |
| OUTSIDE | PC | Computer on the internet |

Cables:

- OUTSIDE:FastEthernet0 to FW:GigabitEthernet0/1
- FW:GigabitEthernet0/2 to SW1:GigabitEthernet0/1
- SERVER:GigabitEthernet0 to SW1:FastEthernet0/1
- ADMIN:FastEthernet0 to SW1:FastEthernet0/2
- STAFF:FastEthernet0 to SW1:FastEthernet0/3

Addressing plan:

| Device | Address | Zone on FW |
|---|---|---|
| FW Gi0/1 | 198.51.100.1/24 | outside |
| FW Gi0/2 | 10.31.1.1/24 | inside |
| SERVER | 10.31.1.10/24 |  |
| ADMIN | 10.31.1.5/24 |  |
| STAFF | 10.31.1.20/24 |  |
| OUTSIDE | 198.51.100.50/24 |  |

## Start

In Studio, choose **Protect an office server with two firewalls** in the Lab list, or open `examples/net-31-office-server-firewalls/net-31-office-server-firewalls.opr` with Open project. Every device is cabled and configured, but the network has faults you must find.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-31-office-server-firewalls/spec.json DEVICE
```

## Tasks

1. **See what is open.** A switch port needs about half a minute after the lab opens before it carries traffic: press +60 s below the map first. Then from OUTSIDE run `portscan 10.31.1.10 1-100`, and from STAFF the same. Note which ports are open to each.
2. **Narrow the network firewall.** On FW replace the rule that lets everything in from outside: the internet may reach SERVER's web page and nothing else. Staff must still be able to reach the internet.
   Hint: `show firewall policy` lists the rules. `no policy outside to inside` removes the rules in one direction, and a direction with no rule that permits is refused.
3. **Turn on intrusion prevention.** On FW turn on the intrusion detector and have it block a source that scans, not only report it.
   Hint: Type `ids ?` in configuration mode.
4. **Give the server its own firewall.** FW never sees traffic between two office computers. On SERVER write rules so that any computer may open the web page, only ADMIN may use FTP (in active mode, account `admin`, password `Files-31`), and nothing else gets in, the test service included. Then turn the firewall on.
   Hint: Decide what happens to traffic that no rule matches. Type `firewall ?`.
5. **Test from three places.** Run `portscan 10.31.1.10 1-100` again from STAFF, then from ADMIN. On ADMIN check that the files can still be listed with `ftp 10.31.1.10 active admin Files-31 ls`. From OUTSIDE scan last, then run **show ids alerts** on FW and try `browse 10.31.1.10` on OUTSIDE. Read the rule counts with `show firewall` on SERVER.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
STAFF> enable
STAFF> portscan 10.31.1.10 7,21,80
```

You should see: Staff reach the web page and nothing else.

```text
Scan of 10.31.1.10: 3 ports tried
open     80
filtered 7,21
Filtered ports gave no answer: something between here and the host drops those connections.
```

```console
ADMIN> enable
ADMIN> portscan 10.31.1.10 7,21,80
```

You should see: The administrator reaches the web page and FTP.

```text
Scan of 10.31.1.10: 3 ports tried
open     21,80
filtered 7
Filtered ports gave no answer: something between here and the host drops those connections.
```

```console
FW> enable
FW> show firewall policy
```

You should see: From outside, only the web page is permitted.

```text
Mode: stateful (replies to permitted connections pass by themselves)
Zone outside: GigabitEthernet0/1
Zone inside: GigabitEthernet0/2

From inside to outside
  10  permit ip any any
  anything else: dropped

From outside to inside
  10  permit tcp any 10.31.1.10:80
  anything else: dropped

Permitted 0, dropped 0 (no rule permits it 0, interface in no zone 0, not part of a known connection 0, blocked source 0)
```

```console
OUTSIDE> enable
OUTSIDE> ping 10.31.1.20
```

You should see: The internet cannot reach the staff computer.

```console
OUTSIDE> portscan 10.31.1.20 445
```

You should see: A connection from the internet to an office computer gets no answer at all.

```text
Scan of 10.31.1.20: 1 port tried
filtered 445
Nothing answered: a firewall or a missing route is dropping the connections.
```

```console
OUTSIDE> portscan 10.31.1.10 1-100
```

You should see: The scan from the internet learns next to nothing.

```console
FW> show ids alerts
```

You should see: FW names the scanning computer and has blocked it.

```text
Detector on: 10 different ports or hosts within 10 s raises an alert; mode block, source blocked for 60 s
Time   Kind       Source         Target      Count  Action
78.0s  port-scan  198.51.100.50  10.31.1.10  10     blocked
Blocked now: 198.51.100.50 (55s left)
```

```console
OUTSIDE> browse 10.31.1.10
```

You should see: For a minute after the scan, even the web page is closed to that computer.

## If a check fails

- ADMIN cannot use FTP: check the address in the rule, and that no blocking rule stands above it.
- OUTSIDE cannot open the page before any scan: check the address and port in the rule from outside to inside. After a scan the block lasts a minute; `clear ids alerts` on FW lifts it at once.

## Go further

- Try `ftp 10.31.1.10 passive admin Files-31 ls` on ADMIN. It fails with SERVER's firewall on: find out which side opens the second connection in each mode.
- Change SERVER's rules so that STAFF may ping it and no other computer may. Which command shows how many packets each rule has matched?
