# Connect a home and a branch to a provider

**Course:** NET, Computer Networking task list. **Topic:** Internet connections. **Time:** about 30 minutes.

Get both sites to the provider's server, then compare how fast each connection is. The line speeds and delays are a simplified model of real lines.

Task list:

- Categorize common WAN technology types and properties.

## The network

A home and a small branch office buy internet service from the same provider. The home uses a DSL modem on its telephone line and must sign in with PPPoE. The branch uses a cable modem on the coaxial cable and is given an address by DHCP. The home router was set up by someone who mistyped something, and the branch router has not been set up at all.

| Device | Model | Role |
|---|---|---|
| HOME-PC | PC | PC at home |
| HOME | R2 | Home router |
| DSL | DSL-MODEM | DSL modem, 3000 m from the provider |
| BR-PC | PC | PC at the branch |
| BRANCH | R2 | Branch router |
| CM | CABLE-MODEM | Cable modem |
| ISP | ISP | Provider's access network |
| ISPR | R2 | Provider's router |
| SRV | SERVER | Server on the internet |

Cables:

- HOME-PC:FastEthernet0 to HOME:GigabitEthernet0/0
- HOME:GigabitEthernet0/1 to DSL:Ethernet0
- DSL:Line0 to ISP:Phone1 (Telephone line, RJ-11, 3000 m)
- BR-PC:FastEthernet0 to BRANCH:GigabitEthernet0/0
- BRANCH:GigabitEthernet0/1 to CM:Ethernet0
- CM:Line0 to ISP:Coax1
- ISP:Uplink1 to ISPR:GigabitEthernet0/0
- ISPR:GigabitEthernet0/1 to SRV:GigabitEthernet0

Addressing plan:

| Device | Interface | IPv4 address | Note |
|---|---|---|---|
| HOME | Gi0/0 | 192.168.1.1/24 | inside |
| HOME | Dialer1 | from the provider | PPPoE, user home, password Maple-Drive-7 |
| HOME-PC | Fa0 | 192.168.1.10/24 | gateway 192.168.1.1 |
| BRANCH | Gi0/0 | 192.168.2.1/24 | inside |
| BRANCH | Gi0/1 | from the provider | DHCP |
| BR-PC | Fa0 | 192.168.2.10/24 | gateway 192.168.2.1 |
| SRV | Gi0 | 198.51.100.10/24 | gateway 198.51.100.1 |

## Start

In Studio, choose **Connect a home and a branch to a provider** in the Lab list, or open `examples/net-26-internet-connections/net-26-internet-connections.opr` with Open project. Every device is cabled and configured, but the network has faults you must find.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-26-internet-connections/spec.json DEVICE
```

## Tasks

1. **Trace both paths.** Follow the cables from each PC to the server. Say what kind of cable and connector leaves each modem (select the cable to see them).
2. **Find out why home is offline.** On HOME run `show pppoe session` and `show ip interface brief`. Read what the session says.
   Hint: The provider checks the name and the password.
3. **Fix the home router.** On the Dialer1 interface of HOME, set the CHAP password from the table. Then run `show pppoe session` again and ping 198.51.100.10 from HOME-PC.
   Hint: interface dialer 1, then ppp chap password.
4. **Set up the branch.** On BRANCH, make Gi0/1 take its address by DHCP, translate the inside network to that address (NAT overload: Gi0/0 is the inside, Gi0/1 the outside) and turn the port on.
   Hint: ip nat inside on g0/0, ip nat outside and ip address dhcp on g0/1; access-list 1 permit 192.168.2.0 0.0.0.255; ip nat inside source list 1 interface g0/1 overload.
5. **Compare the two connections.** From HOME-PC and then from BR-PC run `speedtest 198.51.100.10`. Write down download, upload and delay for each, and say which you would choose for a branch that sends large files to head office.
   Hint: Upload matters for sending.
6. **Look at the packet size limit.** From HOME-PC and from BR-PC run `ping 198.51.100.10 size 1472 df-bit`. One works and one does not. Say why PPPoE leaves less room.
   Hint: PPPoE and PPP put 8 bytes in front of every packet.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
HOME> enable
HOME> show pppoe session
```

You should see: The session is up, with an address from the provider.

```text
Dialer1 over GigabitEthernet0/1: up
  Session 1
  Address 203.0.113.100, the other end 203.0.113.1
  MTU 1492 bytes
```

```console
HOME-PC> enable
HOME-PC> ping 198.51.100.10
```

You should see: The home PC reaches the server.

```console
BR-PC> enable
BR-PC> ping 198.51.100.10
```

You should see: The branch PC reaches the server.

```console
HOME-PC> speedtest 198.51.100.10
```

You should see: The download and upload speeds of the DSL line. Upload is much slower than download.

```text
Speed test with 198.51.100.10: 40.6 kB each way
Delay to the first data: 50 ms
Download:  29 of 29 pieces in 99.2 ms, 6.4 Mb/s
Upload:    29 of 29 pieces in 510.6 ms, 646 kb/s
```

```console
BR-PC> speedtest 198.51.100.10
```

You should see: The cable line is faster in both directions and answers sooner.

```text
Speed test with 198.51.100.10: 40.6 kB each way
Delay to the first data: 30 ms
Download:  29 of 29 pieces in 33.1 ms, 101.5 Mb/s
Upload:    29 of 29 pieces in 45.9 ms, 10.2 Mb/s
```

```console
HOME-PC> ping 198.51.100.10 size 1472 df-bit
```

You should see: A packet of 1500 bytes does not fit through PPPoE.

```console
BR-PC> ping 198.51.100.10 size 1472 df-bit
```

You should see: The same packet fits over the cable line.

## If a check fails

- On HOME, if `show pppoe session` says the provider did not answer, check the cables from HOME through the DSL modem, and the modem's lights.
- If the branch port has no address, turn it on with `no shutdown` and wait a few seconds.
- If a PC reaches its own router but not the server, look at NAT: the inside port, the outside port and the access list.

## Go further

- Open the DSL modem and turn on "A telephone shares this line" without a filter. Watch the Line light and the session, then add the filter.
- Change the DSL line's length to 5000 m and run the speed test again.
