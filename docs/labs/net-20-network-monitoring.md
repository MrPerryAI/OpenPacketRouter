# Find a busy port and a failing link with SNMP

**Course:** NET, Computer Networking task list. **Topic:** Network monitoring. **Time:** about 45 minutes.

Monitor the router and the switch, take a baseline, then find and fix the port that carries far more than it should and the link that collects errors.

Task list:

- Conduct network monitoring to identify performance and connectivity issues, such as packet sniffers, connectivity software, load testing, throughput testers, system logs, history logs, and event logs.
- Use network scanners, such as packet sniffers, intrusion detection software, Intrusion prevention software, and port scanners.

## The network

Staff say that reaching the file server is slow in the mornings. Nobody watches this network. You are going to: the server NMS sits on the office switch SW1 and can poll the router R1 and the switch. The two office PCs are still switched off at the switch (ports FastEthernet0/2 and 0/3), so you can measure the network before the day starts. The file server already sends NMS a steady feed of about 200 kbit/s, which is normal.

| Device | Model | Role |
|---|---|---|
| R1 | R2 | Office router |
| SW1 | S8 | Office switch |
| NMS | server | Monitoring server |
| PC1 | host | Office PC |
| PC2 | host | Office PC |
| FILES | server | File server |

Cables:

- R1:GigabitEthernet0/0 to SW1:GigabitEthernet0/1
- SW1:FastEthernet0/1 to NMS:eth0
- SW1:FastEthernet0/2 to PC1:eth0
- SW1:FastEthernet0/3 to PC2:eth0
- R1:GigabitEthernet0/1 to FILES:eth0

## Start

In Studio, choose **Find a busy port and a failing link with SNMP** in the Lab list, or open `examples/net-20-network-monitoring/net-20-network-monitoring.opr` with Open project. Every device is cabled and configured, but the network has faults you must find.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-20-network-monitoring/spec.json DEVICE
```

## Tasks

1. **Let the monitor in.** Allow reading with SNMP, but only from NMS. On R1: `access-list 10 permit host 10.90.0.10`, `snmp-server community netops ro 10`, `snmp-server location Office cupboard`, `snmp-server contact Help desk`, and so that R1 reports changes by itself, `snmp-server host 10.90.0.10 version 2c netops` and `snmp-server enable traps`. The switch needs the first two lines as well.
2. **Start monitoring.** On NMS, enter `configure terminal`, then use `monitor device 10.90.0.1 community netops`, `monitor device 10.90.0.2 community netops` and `netflow collector` (the first two can also be added under Services, Monitoring). Then have the router count flows: set NetFlow version 9 with ip flow-export version 9, send the records to NMS with ip flow-export destination 10.90.0.10 2055, and type ip flow ingress under interface G0/0.
3. **Record the baseline.** Let the network run for a minute (+60 s), then on NMS run `show monitoring`. Write down the In and Out rate and the input errors of each port that is up. This is what a quiet network looks like.
4. **Open the office.** On SW1, turn the PC ports on: `interface range fa0/2 - 3`, `no shutdown`. Let the network run for two minutes, then on NMS read `show monitoring` again.
5. **Find the busy port.** Which port's rate changed most? Follow it to the device on that cable, and confirm on NMS with `show netflow` which address is sending. Then go to that PC, list its streams with show traffic, and stop the copy that should not be running with no traffic.
6. **Find the failing link.** On which router port does the input error count keep growing? (A few from start-up may already be in the baseline; what matters is that it rises now. Compare readings a minute apart. Even one error more counts.) On R1 read `show interfaces g0/1`, compare the duplex settings at both ends of that cable, and make them match.
7. **Why the community name matters.** Save a capture while NMS polls (switch to Simulation below the map, then Save capture), or open one SNMP frame there. The community name is written in every SNMP message in plain text: anyone who can capture the traffic can read it, and with a read-write name a real device could be changed. That is why it is limited to NMS by an access list, and why SNMP version 3, which encrypts, is preferred on real networks.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
PC1> enable
PC1> ping 10.90.1.10
```

You should see: PC1 reaches the file server.

```console
NMS> enable
NMS> show monitoring
```

You should see: Both devices answer the monitor.

```text
Polling every 10 seconds

R1 (10.90.0.1): answering
  No trap received
Interface           Status  In            Out           Input errors  Output drops
GigabitEthernet0/0  up      654 bit/s     210.1 kbit/s  0             0
GigabitEthernet0/1  up      209.2 kbit/s  0 bit/s       2             0
Serial0/1/0         down    0 bit/s       0 bit/s       0             0
Serial0/1/1         down    0 bit/s       0 bit/s       0             0

SW1 (10.90.0.2): answering
  No trap received
Interface           Status  In            Out           Input errors  Output drops
FastEthernet0/1     up      1.1 kbit/s    212.2 kbit/s  0             0
...
```

```console
NMS> show netflow
```

You should see: The server has flow records from R1.

```console
PC1> show traffic
```

You should see: PC1 is sending nothing it should not.

```text
No traffic is being sent
```

```console
PC2> enable
PC2> show traffic
```

You should see: PC2 is sending nothing it should not.

```text
No traffic is being sent
```

## If a check fails

- A device shows no answer: check the community name is the same on both sides, and that access list 10 permits NMS.
- No errors appear: they need traffic in both directions, so both PC ports have to be on. Let the network run for a minute.
- The monitor shows the last trap each device sent. After you change settings on R1 that is often "configuration changed".

## Go further

- Shut down a PC port and look for the trap on NMS. SW1 does not send traps here: turn them on and compare.
