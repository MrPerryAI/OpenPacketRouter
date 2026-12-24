# Answer time queries and collect event logs

**Course:** ENSA, Enterprise Networking, Security and Automation. **Topic:** Network management. **Time:** about 30 minutes.

Verify that a routed client can query the time server and that the server receives timestamped link events from the router.

Task list:

- Conduct network monitoring to identify performance and connectivity issues, such as packet sniffers, connectivity software, load testing, throughput testers, system logs, history logs, and event logs.

## The network

A maintenance team uses one server for time queries and event logs. The server and a technician's PC plug into different ports on the site router, so the technician reaches the server across a routed link.

| Device | Model | Role |
|---|---|---|
| SITE | R2 | Site router |
| MON | SERVER | NTP and syslog server |
| TECH | PC | Technician PC |

Cables:

- SITE:GigabitEthernet0/0 to MON:GigabitEthernet0
- SITE:GigabitEthernet0/1 to TECH:FastEthernet0

Addressing plan:

| Device | Interface | Address | Default gateway |
|---|---|---|---|
| SITE | Gi0/0 | 10.17.1.1/24 |  |
| SITE | Gi0/1 | 10.17.2.1/24 |  |
| MON | Gi0 | 10.17.1.10/24 | 10.17.1.1 |
| TECH | Fa0 | 10.17.2.10/24 | 10.17.2.1 |

## Start

In Studio, choose **Answer time queries and collect event logs** in the Lab list, or open `examples/ensa-07-ntp-and-syslog/ensa-07-ntp-and-syslog.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/ensa-07-ntp-and-syslog/spec.json DEVICE
```

## Tasks

1. **Address the two networks.** Set the addresses and gateways in the plan. Bring both SITE interfaces up.
2. **Start the server services.** On MON, enable NTP with `ntp master 3` and start the syslog receiver with `service syslog`. Use `show ntp` on MON to check the server's stratum and query count.
3. **Set up timestamped logging.** On SITE, set the clock to 09:00 UTC on 6 May 2026. Enable the local log buffer, send informational and higher severity events to 10.17.1.10, and use date and time timestamps.
4. **Generate link events.** Wait one second after configuring logging. Shut down SITE Gi0/1, wait another second and bring it back up. Leave Gi0/0 up so the router can deliver both events. Use `show logging` on SITE and `show syslog` on MON to compare the messages.
5. **Query NTP from the technician PC.** On TECH, run `ntp query 10.17.1.10`. Use `show ntp` on MON to see the answered queries.
6. **Synchronize the router.** Set MON to 09:30 UTC on 6 May 2026. On SITE, run `ntp server 10.17.1.10` in configuration mode. Wait ten seconds, then check `show ntp status` and `show clock`.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
TECH> enable
TECH> ping 10.17.1.10
```

You should see: TECH can reach the management server after Gi0/1 comes back up.

```console
TECH> ntp query 10.17.1.10
```

You should see: MON answers at stratum 3.

```text
NTP server 10.17.1.10 answered: stratum 3, version 4
```

```console
MON> enable
MON> show ntp
```

You should see: MON reports stratum 3 and has answered a query.

```console
SITE> enable
SITE> show logging
```

You should see: SITE shows the collector address, date and time timestamps, and a link-down event for Gi0/1.

```text
Event messages: 5 so far
Console logging: level debugging, 5 messages shown
Buffer logging: level debugging, 4096 bytes, 5 messages kept
Syslog servers: 10.17.1.10 (level informational, 5 sent)
Timestamps: datetime

Log buffer, oldest first:
May  6 09:00:04.000: %LINK-5-CHANGED: Interface GigabitEthernet0/1 is now administratively down
May  6 09:00:04.000: %LINEPROTO-5-UPDOWN: Line protocol on GigabitEthernet0/1 is now down
May  6 09:01:07.000: %SYS-5-CONFIG_I: Configured from console by console
May  6 09:01:07.000: %LINK-3-UPDOWN: Interface GigabitEthernet0/1 is now up
May  6 09:01:07.000: %LINEPROTO-5-UPDOWN: Line protocol on GigabitEthernet0/1 is now up
```

```console
MON> show syslog
```

You should see: MON received both Gi0/1 link events from SITE.

```text
<189>May  6 09:00:04 SITE LINK: %LINK-5-CHANGED: Interface GigabitEthernet0/1 is now administratively down
<189>May  6 09:00:04 SITE LINEPROTO: %LINEPROTO-5-UPDOWN: Line protocol on GigabitEthernet0/1 is now down
<189>May  6 09:01:07 SITE SYS: %SYS-5-CONFIG_I: Configured from console by console
<187>May  6 09:01:07 SITE LINK: %LINK-3-UPDOWN: Interface GigabitEthernet0/1 is now up
<189>May  6 09:01:07 SITE LINEPROTO: %LINEPROTO-5-UPDOWN: Line protocol on GigabitEthernet0/1 is now up
```

```console
SITE> show ntp status
```

You should see: SITE follows MON at stratum 4.

```text
Clock is synchronized at stratum 4, reference is 10.17.1.10
```

```console
SITE> show clock
```

You should see: SITE shows MON's time in UTC.

## If a check fails

- If MON receives no logs, check that syslog is running and that Gi0/0 stays up while you cycle Gi0/1.
- If no NTP query is counted, confirm the query source can reach MON and that NTP is enabled on MON.

## Go further

- Set the trap level to warnings, cycle Gi0/1 again and compare which new messages reach MON.
