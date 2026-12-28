# Find each layer of the OSI model in one request

**Course:** NET, Computer Networking task list. **Topic:** Network models. **Time:** about 40 minutes.

Match the layers of the OSI and TCP/IP models to what a device shows: the link, the MAC address, the IP address, the port and the application.

Task list:

- Explain, compare, and contrast the layers of the TCP/IP and OSI models.
- Explain the function of the TCP/IP protocol suite, such as FTP, DHCP, DNS.
- Identify commonly used well-known TCP and UDP ports and their services.
- Utilize command line/graphical tools and interpret the output to verify functionality including, Traceroute, Ipconfig, Ifconfig, and Ping.

## The network

A PC asks a server for a name lookup and a file list. The request crosses a switch and a router. At each step a different layer decides what happens: the cable carries bits, the switch reads the MAC address, the router reads the IP address, the server reads the port and answers the application.

| Device | Model | Role |
|---|---|---|
| PC1 | PC | Client PC |
| SW1 | S8 | Switch (Layer 2) |
| R1 | R2 | Router (Layer 3) |
| SRV | SERVER | Server (DNS and FTP) |

Cables:

- PC1:FastEthernet0 to SW1:FastEthernet0/1
- SW1:GigabitEthernet0/1 to R1:GigabitEthernet0/0
- R1:GigabitEthernet0/1 to SRV:GigabitEthernet0

Addressing plan:

| Device | Interface | IPv4 address | Gateway |
|---|---|---|---|
| PC1 | Fa0 | 10.93.1.10/24 | 10.93.1.1 |
| R1 | Gi0/0 | 10.93.1.1/24 |  |
| R1 | Gi0/1 | 10.93.2.1/24 |  |
| SRV | Gi0 | 10.93.2.10/24 | 10.93.2.1 |

## Start

In Studio, choose **Find each layer of the OSI model in one request** in the Lab list. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-10-osi-layers/spec.json DEVICE
```

## Tasks

1. **Build the network.** Address the devices from the plan and bring up the router ports. On SRV start DNS with the name `files.lab.test` for 10.93.2.10, and start the FTP service with the user `lab` and password `osi93`. In Services, add a file named `readme.txt` under FTP.
2. **Layer 1: the link.** On SW1 run `show interfaces status`. The ports that connect are up at a speed and duplex. A cable that is unplugged or shut down stops everything above it.
3. **Layer 2: the MAC address.** Ping SRV from PC1, then run `show mac address-table` on SW1 and `show arp` on PC1. The switch forwards by MAC address, and the PC maps its gateway's IP address to a MAC address. The MAC address of SRV never reaches PC1: a router replaces the Ethernet header at each hop.
4. **Layer 3: the IP address.** Run `show ip route` on R1 and `traceroute 10.93.2.10` on PC1. The router decides by IP address and TTL, and it appears as a hop; the switch does not.
5. **Layers 4 and 7: the port and the application.** From PC1 run `nslookup files.lab.test 10.93.2.10` (DNS, UDP port 53) and `ftp 10.93.2.10 passive lab osi93 ls` (FTP, TCP port 21). The port number tells the server which program receives the data, and the application defines what the data means.
6. **See it in a frame.** In Studio switch to Simulation mode, ping SRV from PC1 and step forward. Select a frame, choose Inspect frame, and read its Ethernet, IP and ICMP parts. Compare the frame leaving PC1 with the frame leaving R1: the MAC addresses change, the IP addresses stay the same. Then run a DNS lookup in Simulation mode and find the UDP port.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

At the SW1 console:

```console
Switch> enable
Switch# show interfaces status
```

You should see: Layer 1: both used ports are connected.

```console
PC1> enable
PC1# ping 10.93.2.10
```

You should see: Layers 1 to 3 work end to end.

At the SW1 console:

```console
Switch# show mac address-table
```

You should see: Layer 2: the switch learned one MAC address on the PC's port and the router's MAC address on the uplink.

```text
VLAN  MAC                Port                Age (s)
1     02:00:00:00:00:01  FastEthernet0/1     1
1     02:00:00:00:00:0c  GigabitEthernet0/1  1
2 entries
```

```console
PC1# show arp
```

You should see: Layer 2: the PC knows only its gateway's MAC address, not the server's. In the State column, `reachable` means the gateway answered recently and `stale` means it has not; the PC still uses it.

```text
Address    MAC                Interface      State
10.93.1.1  02:00:00:00:00:0c  FastEthernet0  reachable
```

```console
PC1# traceroute 10.93.2.10
```

You should see: Layer 3: the router is hop 1 and the server is hop 2. The switch is not a hop.

```text
Route to 10.93.2.10:
  1  10.93.1.1
  2  10.93.2.10  (destination reached)
Destination 10.93.2.10 reached.
```

At the R1 console:

```console
Router> enable
Router# show ip route
```

You should see: Layer 3: R1 holds a connected route for each subnet.

```text
Legend: C = connected network, S = static route

C  10.93.1.0/24 on GigabitEthernet0/0 (directly connected)
C  10.93.2.0/24 on GigabitEthernet0/1 (directly connected)
```

```console
PC1# nslookup files.lab.test 10.93.2.10
```

You should see: Layers 4 and 7: DNS answers over UDP port 53.

```text
Server:  10.93.2.10
Name:    files.lab.test
Address: 10.93.2.10
```

```console
PC1# ftp 10.93.2.10 passive lab osi93 ls
```

You should see: Layers 4 and 7: FTP lists the files over TCP port 21.

```text
readme.txt
```

## If a check fails

- If the MAC table on SW1 is empty, run the ping first: a switch learns addresses from the frames it sees.
- If traceroute shows the server as hop 1, the router is missing from the path: check the cabling and the gateway.

## Go further

- Fill in a table with the rows Application, Transport, Network, Data link and Physical, and write the evidence you found for each next to the command that showed it.
