# Put a phone call ahead of a download

**Course:** NET, Computer Networking task list. **Topic:** Quality of service. **Time:** about 30 minutes.

Sort packets into classes, give voice priority on a slow line, and show the difference in numbers.

Task list:

- Identify the basic elements of unified communication technology, such as VoIP, video, real time services, POS, and UC devices

## The network

Two offices are joined by a 128 kbit/s serial line between R1 and R2. Each office has an IP phone, and R1 manages the calls. A PC behind the first phone uses a server in the second office. Addresses, routes, DHCP and the phone numbers are set up already: PH1 is line 1001 and PH2 is line 1002.

| Device | Model | Role |
|---|---|---|
| R1 | R2 | Office 1 router and call manager |
| R2 | R2 | Office 2 router |
| PH1 | IP-PHONE | Phone in office 1 |
| PH2 | IP-PHONE | Phone in office 2 |
| PC1 | PC | PC behind PH1 |
| SERVER | SERVER | Server in office 2 |

Cables:

- R1:Serial0/1/0 to R2:Serial0/1/0 (serial cable)
- PH1:FastEthernet0 to R1:GigabitEthernet0/0
- PC1:FastEthernet0 to PH1:FastEthernet1
- PH2:FastEthernet0 to R2:GigabitEthernet0/0
- SERVER:GigabitEthernet0 to R2:GigabitEthernet0/1

Addressing plan:

| Device | Interface | Address |
|---|---|---|
| R1 | Gi0/0 | 10.35.1.1/24 |
| R1 | Se0/1/0 | 10.35.0.1/30 |
| R2 | Se0/1/0 | 10.35.0.2/30 |
| R2 | Gi0/0 | 10.35.2.1/24 |
| R2 | Gi0/1 | 10.35.3.1/24 |
| PC1 | Fa0 | 10.35.1.50/24 |
| SERVER | Gi0 | 10.35.3.10/24 |

## Start

In Studio, choose **Put a phone call ahead of a download** in the Lab list. Every device is cabled and configured. No quality of service is set.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-35-quality-of-service/spec.json DEVICE
```

## Tasks

1. **Measure the quiet line.** Wait half a minute for the phones to register (`show ephone` on R1). On PC1 run `ping 10.35.3.10` and note the times. Open PH1, choose the Phone tab, call 1002, answer on PH2, talk for about 20 seconds and hang up. Run `show phone` on PH1 and note the loss and delay.
2. **Start the download.** On SERVER run `traffic 10.35.1.50 rate 200kbit`: it sends more than the line can carry. Wait 10 seconds, then ping and call again. Which pings are answered, and what does `show phone` on PH1 say now?
3. **Sort the traffic into classes.** The download fills the line from office 2 to office 1, so the policy belongs on R2. The phones mark their voice DSCP EF and their call signalling CS3. On R2 type `class-map match-any VOICE`, then `match ip dscp ef`. Do the same for SIGNAL (`match ip dscp cs3`) and PING (`match protocol icmp`).
4. **Write the policy and use it.** On R2 create `policy-map WAN`. Give VOICE `priority 16`, SIGNAL `bandwidth 8` and PING `bandwidth 16`; everything else stays in class-default. Put it on the serial port with `service-policy output WAN`.
   Hint: These phones send fewer voice packets than real ones, about 9 kbit/s for one call, so 16 kbit/s is enough here.
5. **Measure again.** With the download still running, ping and call once more. Then run `show policy-map interface` on R2: which classes lose packets, and which lose none? Stop the stream with `no traffic` on SERVER.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
R1> enable
R1> show ephone
```

You should see: Both phones are registered, each with its number.

```text
Call manager at 10.35.1.1 port 2000
ephone 1  0200.0000.0005  registered
  Line: 1001  Name: PH1  Address: 10.35.1.2  Call: idle
ephone 2  0200.0000.0007  registered
  Line: 1002  Name: PH2  Address: 10.35.2.2  Call: idle
```

On SERVER, run `traffic 10.35.1.50 rate 200kbit`. It prints nothing. The download starts.

```console
PC1> enable
PC1> ping 10.35.3.10
```

You should see: Pings are answered while the download runs.

```console
PH1> enable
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
Last call: 1002, You hung up after 31 s
  Voice received 155 of 155 packets, loss 0 %, delay 48.1 ms, jitter 13.2 ms
```

```console
PH1> show phone
```

You should see: The voice from PH2 arrived complete, although the line was full.

```text
IP phone (teaching model)
  State: ready
  MAC address: 0200.0000.0005
  Call manager: 10.35.1.1
  Registered as 1001
  Voice VLAN: none learned (untagged)
  IPv4 address: 10.35.1.2/24 (DHCP)
  Switch: R1, port GigabitEthernet0/0
  Ports: Fa0 to the switch, Fa1 to the PC (passes the PC's traffic through untagged)
No call
Last call: 1002, You hung up after 31 s
  Voice received 155 of 155 packets, loss 0 %, delay 48.1 ms, jitter 13.2 ms
```

```console
R2> enable
R2> show policy-map interface
```

You should see: Only class-default loses packets.

```text
Serial0/1/0: policy map WAN, output, line 128 kbit/s
Class          Setting       Packets  Bytes    Sent  Queue drops  Over rate  Waiting
VOICE          priority 16   155      31930    155   0            0          0
SIGNAL         bandwidth 8   26       2051     26    0            0          0
PING           bandwidth 16  4        200      4     0            0          0
class-default  -             1454     1503436  867   538          0          49
```

On SERVER, run `no traffic`. It prints nothing. The download stops.

## If a check fails

- If the counters of a class stay at 0, check its match line on R2 with `show class-map`.
- If the call is still poor, check that the policy is on R2, on the serial port, and in the output direction: `show policy-map interface` on R2.
- A port with no line rate never makes anything wait, so priority does nothing there. The LAN ports of these routers are like that.

## Go further

- Remove the PING class from the policy and ping again. Are the pings still answered? Read Waiting for class-default in `show policy-map interface`: each of those packets is about 1000 bytes on a 128 kbit/s line. How long is a ping's reply behind them, and how does that compare with the 2 seconds a ping waits?
- Add `police 32000` to class-default. What changes in the queue drops and the over rate column?
