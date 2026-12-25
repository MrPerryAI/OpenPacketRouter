# Share files peer to peer and from a server

**Course:** NET, Computer Networking task list. **Topic:** Logical topologies. **Time:** about 30 minutes.

Tell the physical topology (a star around one switch) from the logical one (peer to peer, or client and server), and see what each depends on.

Task list:

- Explain common logical network topologies and their characteristics, including peer to peer and client/server.
- Identify common physical network topologies.
- Explain the function of the TCP/IP protocol suite, such as FTP, DHCP, DNS.

## The network

A design studio cables every device to one switch: that is the physical topology, a star. How files move between the devices is the logical topology. Ana's PC shares her sketch directly with other PCs, as a peer. The studio's shared price list sits on a file server that every PC asks, as a client.

| Device | Model | Role |
|---|---|---|
| SW1 | S8 | Studio switch (centre of the star) |
| ANA | PC | Peer: shares sketch.txt |
| BEN | PC | Peer and client |
| CARA | PC | Client |
| SRV | SERVER | File server: holds prices.txt |

Cables:

- ANA:FastEthernet0 to SW1:FastEthernet0/1
- BEN:FastEthernet0 to SW1:FastEthernet0/2
- CARA:FastEthernet0 to SW1:FastEthernet0/3
- SRV:GigabitEthernet0 to SW1:FastEthernet0/4

Addressing plan:

| Device | Interface | IPv4 address | Serves |
|---|---|---|---|
| ANA | Fa0 | 10.92.0.11/24 | sketch.txt, user `share`, password `peer92` |
| BEN | Fa0 | 10.92.0.12/24 |  |
| CARA | Fa0 | 10.92.0.13/24 |  |
| SRV | Gi0 | 10.92.0.10/24 | prices.txt, user `staff`, password `srv92` |

## Start

In Studio, choose **Share files peer to peer and from a server** in the Lab list, or open `examples/net-09-peer-and-client-server/net-09-peer-and-client-server.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-09-peer-and-client-server/spec.json DEVICE
```

## Tasks

1. **Address the devices.** Set the addresses from the plan. All four devices use one subnet and need no gateway. Ping each from CARA.
2. **Make ANA a peer.** On ANA open Services and start the FTP service with the user `share` and publish the file `sketch.txt` with the text `Logo draft`. ANA is both a user's PC and a file source.
3. **Make SRV the server.** On SRV open Services and start the FTP service with the user `staff` and publish `prices.txt` with the text `Rate card`.
4. **Fetch from both.** From CARA download `sketch.txt` from ANA, then `prices.txt` from SRV. Do the same from BEN.
5. **Compare what each design depends on.** The peer file exists only while ANA is on and sharing. The server file is available whenever SRV is up, and one place holds the price list for everyone. Write one sentence on what each design costs: a peer needs nothing extra but each PC must be on, a server needs a machine that is always on and someone to look after it.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
CARA> enable
CARA> ping 10.92.0.11
```

You should see: CARA reaches ANA.

```console
CARA> ping 10.92.0.10
```

You should see: CARA reaches the server.

```console
CARA> ftp 10.92.0.11 passive share peer92 get sketch.txt
```

You should see: CARA downloads the sketch from ANA's PC: a peer is serving it.

```text
Logo draft
```

```console
CARA> ftp 10.92.0.10 passive staff srv92 get prices.txt
```

You should see: CARA downloads the price list from the server.

```text
Rate card
```

```console
BEN> enable
BEN> ftp 10.92.0.11 passive share peer92 get sketch.txt
```

You should see: BEN gets the same sketch from ANA.

```text
Logo draft
```

```console
BEN> ftp 10.92.0.10 passive staff srv92 get prices.txt
```

You should see: BEN gets the same price list from the server.

```text
Rate card
```

```console
BEN> ftp 10.92.0.11 passive share peer92 get prices.txt
```

You should see: ANA does not hold the price list. Each source serves only its own files.

```text
% 550 File unavailable
```

## If a check fails

- If a connection is refused, check that FTP is on. If sign-in fails, check the user and password in the plan. ANA and SRV use different accounts.
- If a file is unavailable, check its name on the device that serves it with `show running-config`.

## Go further

- On ANA run `no service ftp` and fetch the sketch again. Expect `% refused` because ANA has stopped accepting FTP connections. Then explain what a copy on SRV would change.
