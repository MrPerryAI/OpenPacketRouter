# Watch TCP slow down after a loss

**Course:** ITN, Introduction to Networks. **Topic:** Transport layer. **Time:** about 15 minutes.

Use a capture to explain how acknowledgments and loss change the number of segments TCP can send at once.

Task list:

- Explain the function of the TCP/IP protocol suite, such as FTP, DHCP, DNS.

## The network

A PC uploads 70 segments to a server. Each trip across the link takes 20 milliseconds.

| Device | Model | Role |
|---|---|---|
| PC | PC | Sender |
| SERVER | SERVER | Receiver |

Cables:

- PC:FastEthernet0 to SERVER:GigabitEthernet0

## Start

In Studio, choose **Watch TCP slow down after a loss** in the Lab list. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/itn-11-tcp-window/spec.json DEVICE
```

## Tasks

1. **Set up the sender.** Give PC 192.0.2.20/24. Each full segment carries 1,448 bytes. How many segments make up 101,360 bytes?
2. **Connect the receiver.** Give SERVER 192.0.2.10/24. Ping it from PC. How long does a round trip take?
3. **Run both uploads.** In configuration mode on SERVER enter `service tcp-discard 9`. The server acknowledges the data without sending a copy back. The two uploads under Actions ran when the lab opened, before PC had an address, so they failed. Select Simulation, then **Run the actions again** under Actions: the network starts again with your settings. Step through the first upload. Count only data leaving PC before the first acknowledgment returns (a data frame shows 1448 B, a bare acknowledgment shows ACK). Predict the next two counts if each acknowledgment frees one place and adds another. Check for bursts of 10, 20 and 40. The next upload loses segment 35. Step through the repeated acknowledgments and find the resend. Now click PC and scroll the right column down to **TCP congestion window**. The table is there only while a connection is open, so select a frame of the upload first. Select the data frames that leave PC before the resend: the window climbs to 40. Select the resend: the window reads 44 and the Slow-start threshold 22, half of it. The window drops to 22 when the resend is acknowledged, but no frame shows it: PC sends nothing more until its one-second pause is over. Count the bursts now: the first is 10 again, because TCP starts carefully after a pause. The second goes up to the threshold of 22. By how much does each burst after that grow?

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
PC> enable
PC# ping 192.0.2.10
```

You should see: The receiver answers.

```console
SERVER> enable
SERVER# netstat -a
```

You should see: The server listens on TCP port 9.

```text
Active connections

  Proto  Local address   Foreign address   State
  TCP    0.0.0.0:9       0.0.0.0:0         LISTENING
```

## If a check fails

- If the transfer is refused, use netstat -a on SERVER to check that port 9 is open.
