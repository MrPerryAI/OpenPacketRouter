# Server services (syslog and NTP) vs real Linux tools

Checks the engine's syslog receiver and NTP server against the tools real hosts use as clients.

## Run it

```
validate/docker/run.sh services
```

CI step: **Server services vs real Linux tools (syslog with util-linux logger, NTP with ntpdate; stored messages and frames)**. Needs root, `unshare`, iproute2, util-linux `logger` and `ntpdate`; in CI missing tools fail the step.

## How Linux is configured

A node with `services.syslog` runs `syslog_server.py` (UDP 514), which stores each datagram. A node with `services.ntp` runs `ntp_server.py FILE STRATUM` (UDP 123), which answers client queries (mode 3, at least 48 bytes) at the stratum from the spec and logs `vn=… mode=… len=…` for every datagram. The syslog client is `logger -n HOST -P 514 -d --rfc3164 -t TAG -p FACILITY.SEVERITY MESSAGE`; the NTP client is `ntpdate -q -u HOST`.

## Cases

| Spec | Actions |
|---|---|
| `syslog-lan` | A sends a plain message; B sends tag `monitor`, `local4.warning`; A sends tag `cron`, `cron.info` with a colon in the text; A sends to 10.0.0.20, where nobody listens |
| `ntp-lan` | A, B, then A again query the server 10.0.0.10 |

## Compared, per action

- Syslog: what the receiver stored: priority, tag and text. The timestamp and hostname are dropped on both sides (wall clock and host name).
- NTP: success, server address, stratum, and the datagram log the server wrote (version, mode, length of each request).
- The frame count on every cable direction.

## Not compared

- Timestamps in NTP replies and syslog headers, offset and delay, and NTP version as printed by `ntpdate` (it is dropped from the comparison; the server's own log carries the version).
- Syslog over TCP, RFC 5424 format, and relaying.
- NTP authentication, source selection and clock discipline over successive polls. A separate clock sample compares the adjustment and resulting UTC time exactly with NTPsec's client calculation.
- The Linux servers are small stand-in scripts, not `rsyslog` or `ntpd`.

Output: `results.md` and `mismatches.json` here.
