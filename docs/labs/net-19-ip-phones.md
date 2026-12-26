# Set up IP phones and make a call

**Course:** NET, Computer Networking task list. **Topic:** Voice over IP. **Time:** about 45 minutes.

Get two IP phones to register with a router that manages calls, place a call, and see how voice and call signalling are carried.

Task list:

- Identify the basic elements of unified communication technology, such as VoIP, video, real time services, POS, and UC devices

## The network

A small office has two IP phones on one switch, SW1, which powers them. The office PC is plugged into the back of the first phone. The router R1 is to hand out addresses and manage the calls. The reception phone, PH1, is to be line 1001 and the workshop phone, PH2, line 1002.

| Device | Model | Role |
|---|---|---|
| R1 | R2 | Router, DHCP server and call manager |
| SW1 | S24-PoE | PoE switch |
| PH1 | IP-PHONE | Reception phone |
| PH2 | IP-PHONE | Workshop phone |
| PC1 | PC | Office PC behind PH1 |

Cables:

- R1:GigabitEthernet0/0 to SW1:FastEthernet0/24
- PH1:FastEthernet0 to SW1:FastEthernet0/1
- PH2:FastEthernet0 to SW1:FastEthernet0/2
- PC1:FastEthernet0 to PH1:FastEthernet1

Addressing plan:

| VLAN | Use | SW1 ports | Gateway on R1 |
|---|---|---|---|
| 10 | Computers | Fa0/1, Fa0/2 | Gi0/0.10, 10.19.10.1/24 |
| 20 | Voice | Fa0/1, Fa0/2 | Gi0/0.20, 10.19.20.1/24 |

## Start

In Studio, choose **Set up IP phones and make a call** in the Lab list, or open `examples/net-19-ip-phones/net-19-ip-phones.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-19-ip-phones/spec.json DEVICE
```

## Tasks

1. **Set up the switch.** On SW1 create VLAN 10 (DATA) and VLAN 20 (VOICE). Make Fa0/1 and Fa0/2 access ports in VLAN 10 with voice VLAN 20, and make Fa0/24 a trunk.
2. **Route and hand out addresses.** On R1 bring up Gi0/0 and create subinterfaces Gi0/0.10 and Gi0/0.20 with the addresses in the plan. Create DHCP pools DATA and VOICE. The VOICE pool must also give out option 150, the address of the call manager: 10.19.20.1. Give PC1 an address by DHCP.
   Hint: Type `option ?` in the DHCP pool.
3. **Start the call manager.** On R1 enter `telephony-service`. Allow two phones and two numbers, and set the source address to 10.19.20.1, port 2000.
4. **Give each phone its number.** Create ephone-dn 1 with number 1001 and ephone-dn 2 with number 1002. Then create ephone 1 for PH1 and ephone 2 for PH2: each needs the phone's MAC address and button 1 tied to its ephone-dn. Read the MAC address with `show phone` on each phone. `show ephone` on R1 shows what registered.
   Hint: `button 1:2` puts ephone-dn 2 on the first button.
5. **Make a call.** Open PH1, choose the Phone tab, dial 1002 and press Call. Answer on PH2. Talk for a few seconds in Simulation mode and open a voice packet and a call control packet: compare their priority markings and the path each one takes. Hang up and read the figures for the call.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
R1> enable
R1> show ephone
```

You should see: Both phones are registered, each with its number.

```text
Call manager at 10.19.20.1 port 2000
ephone 1  0200.0000.001e  registered
  Line: 1001  Name: PH1  Address: 10.19.20.2  Call: idle
ephone 2  0200.0000.0020  registered
  Line: 1002  Name: PH2  Address: 10.19.20.3  Call: idle
```

```console
PH1> enable
PH1> show phone
```

You should see: The reception phone knows its number.

```text
IP phone (teaching model)
  State: ready
  MAC address: 0200.0000.001e
  Call manager: 10.19.20.1
  Registered as 1001
  Voice VLAN: 20 (learned from CDP, frames tagged)
  IPv4 address: 10.19.20.2/24 (DHCP)
  Switch: Switch, port FastEthernet0/1
  Ports: Fa0 to the switch, Fa1 to the PC (passes the PC's traffic through untagged)
No call
```

```console
PH1> call 1002
```

You should see: PH1 is calling line 1002.

```text
Calling 1002
```

```console
PH2> enable
PH2> answer
```

You should see: PH2 takes the call from 1001.

```text
Connected to 1001, 1 s, 5 voice packets received
```

```console
PH1> hangup
```

You should see: The call ends.

```text
No call
Last call: 1002, You hung up after 6 s
  Voice received 30 of 30 packets, loss 0 %, delay 2.1 ms, jitter 0 ms
```

```console
PH2> show phone
```

You should see: PH2 reports how the voice arrived: nothing lost, with its delay and jitter.

```text
IP phone (teaching model)
  State: ready
  MAC address: 0200.0000.0020
  Call manager: 10.19.20.1
  Registered as 1002
  Voice VLAN: 20 (learned from CDP, frames tagged)
  IPv4 address: 10.19.20.3/24 (DHCP)
  Switch: Switch, port FastEthernet0/2
  Ports: Fa0 to the switch, Fa1 to the PC (passes the PC's traffic through untagged)
No call
Last call: 1001, Call ended by the other phone after 6 s
  Voice received 30 of 30 packets, loss 0 %, delay 2.1 ms, jitter 0 ms
```

```console
PC1> enable
PC1> ping 10.19.10.1
```

You should see: The PC behind the phone reaches its own gateway.

## If a check fails

- A phone learns its voice VLAN from the switch's next CDP message, which can take a minute after you set it.
- A phone with no address: check the voice VLAN on its port, that Fa0/24 is a trunk and that the VOICE pool matches Gi0/0.20.
- A phone that says it has no call manager address: the pool it uses has no option 150.
- A phone that is registered but has no line number: the MAC address on its ephone does not match `show phone`, or the ephone has no button.
- A call that connects but is silent: look for an access list that blocks UDP ports 16384 to 32767.

## Go further

- Start a call, then run `no telephony-service` on R1. Can the two people still hear each other? Can a new call be made? To restore service, recreate the ephone-dns and ephones too.
- Set the voice VLAN on Fa0/2 to 30, wait a minute, and run `show phone` on PH2. Which VLAN is it in, and why does it have no address? Then set it back to 20.
- Block TCP port 2000 with an access list on Gi0/0.20 and watch what the phones report.
