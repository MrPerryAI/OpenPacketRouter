# Get a restaurant's phones working

**Course:** NET, Computer Networking task list. **Topic:** Voice over IP faults. **Time:** about 40 minutes.

Get all three phones registered with their numbers, so that the front desk can call the office and the kitchen.

Task list:

- Identify the basic elements of unified communication technology, such as VoIP, video, real time services, POS, and UC devices
- Configure a PoE switch and VLANs.
- Implement network troubleshooting methodologies.

## The network

A restaurant has three IP phones, powered by the switch SW1; none has its own power supply. The router R1 gives them addresses and manages the calls. Since the weekend none of the calls go through. The handover note says: "Electrician was in the switch cupboard. New handset in the kitchen, the old one was dropped in the sink." The front desk is line 1001, the office 1002 and the kitchen 1003.

| Device | Model | Role |
|---|---|---|
| R1 | R2 | Router, DHCP server and call manager |
| SW1 | S8-PoE | PoE switch |
| FRONT | IP-PHONE | Front desk phone |
| OFFICE | IP-PHONE | Office phone |
| KITCHEN | IP-PHONE | Kitchen phone |

Cables:

- R1:GigabitEthernet0/0 to SW1:GigabitEthernet0/1
- FRONT:FastEthernet0 to SW1:FastEthernet0/1
- OFFICE:FastEthernet0 to SW1:FastEthernet0/2
- KITCHEN:FastEthernet0 to SW1:FastEthernet0/3

Addressing plan:

| VLAN | Use | SW1 ports | Gateway on R1 | DHCP pool |
|---|---|---|---|---|
| 10 | DATA | Fa0/1 to Fa0/3 | Gi0/0.10, 10.30.10.1/24 | DATA |
| 20 | VOICE | Fa0/1 to Fa0/3 | Gi0/0.20, 10.30.20.1/24 | VOICE, with the call manager at 10.30.20.1 |

## Start

In Studio, choose **Get a restaurant's phones working** in the Lab list, or open `examples/net-30-phone-faults/net-30-phone-faults.opr` with Open project. Every device is cabled and configured, but the network has faults you must find.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-30-phone-faults/spec.json DEVICE
```

## Tasks

1. **Look before changing.** Press +60 s below the map so the switch ports and phones have had time to start. Then open each phone and run **show phone**. On SW1 run `show power inline` and `show vlan brief`. Write down, for each phone, how far it gets: power, voice VLAN, address, call manager, line number.
   Hint: A phone needs each of those in that order, so the first one missing is where to look.
2. **Power and VLAN.** Fix the phones that are dark or have no address. No power adapters are available, so the switch must power them.
   Hint: Compare each phone's switch port with one that gets further.
3. **Call manager.** With addresses in place, find why no phone registers.
   Hint: **show phone** says which call manager address the phone was given. Compare it with `telephony-service` on R1.
4. **Line numbers.** Run `show ephone` on R1. Make sure every phone has its number.
   Hint: R1 knows a phone only by its MAC address.
5. **Test the calls.** From FRONT call 1002 and answer on OFFICE, then hang up. Do the same with 1003 and KITCHEN. In the Phone tab of each phone, or with `call`, `answer` and `hangup` at its console.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
R1> enable
R1> show ephone
```

You should see: All three phones are registered, each with its number.

```text
Call manager at 10.30.20.1 port 2000
ephone 1  0200.0000.000d  registered
  Line: 1001  Name: FRONT  Address: 10.30.20.2  Call: idle
ephone 2  0200.0000.000f  registered
  Line: 1002  Name: OFFICE  Address: 10.30.20.3  Call: idle
ephone 3  0200.0000.0011  registered
  Line: 1003  Name: KITCHEN  Address: 10.30.20.4  Call: idle
```

```console
FRONT> enable
FRONT> call 1002
```

You should see: The front desk is calling the office.

```text
Calling 1002
```

```console
OFFICE> enable
OFFICE> answer
```

You should see: The office takes the call.

```text
Connected to 1001, 1 s, 5 voice packets received
```

```console
FRONT> hangup
```

You should see: The call ends.

```text
No call
Last call: 1002, You hung up after 6 s
  Voice received 30 of 30 packets, loss 0 %, delay 2.1 ms, jitter 0 ms
```

```console
FRONT> call 1003
```

You should see: The front desk is calling the kitchen.

```text
Calling 1003
Last call: 1002, You hung up after 6 s
  Voice received 30 of 30 packets, loss 0 %, delay 2.1 ms, jitter 0 ms
```

```console
KITCHEN> enable
KITCHEN> answer
```

You should see: The new kitchen handset takes the call.

```text
Connected to 1001, 1 s, 5 voice packets received
```

```console
KITCHEN> hangup
```

You should see: The call ends.

```text
No call
Last call: 1001, You hung up after 6 s
  Voice received 30 of 30 packets, loss 0 %, delay 2.1 ms, jitter 0 ms
```

## If a check fails

- A phone learns its voice VLAN from the switch's next CDP message, which can take a minute after you set it.
- A phone that still shows an old setting has not asked for it again yet. Wait two minutes (+60 s below the map), or turn its switch port's power off and on again.

## Go further

- Make a call, then turn off the power to the front desk phone's port while you are talking. What does the other phone report?
