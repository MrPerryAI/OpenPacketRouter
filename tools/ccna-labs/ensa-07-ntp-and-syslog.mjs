import {ping} from "./lib.mjs";

export default {
  id: "ensa-07-ntp-and-syslog",
  course: "ENSA",
  topic: "Network management",
  covers: ["network-monitoring"],
  title: "Answer time queries and collect event logs",
  about: "Run NTP and syslog on a management server and check timestamped router events at both ends.",
  minutes: 30,
  goal: "Verify that a routed client can query the time server and that the server receives timestamped link events from the router.",
  scenario: "A maintenance team uses one server for time queries and event logs. The server and a technician's PC plug into different ports on the site router, so the technician reaches the server across a routed link.",
  roles: {SITE: "Site router", MON: "NTP and syslog server", TECH: "Technician PC"},
  nodes: [
    {name: "SITE", kind: "router", model: "R2"},
    {name: "MON", kind: "server", model: "SERVER"},
    {name: "TECH", kind: "host", model: "PC"},
  ],
  links: [
    ["SITE:GigabitEthernet0/0", "MON:GigabitEthernet0"],
    ["SITE:GigabitEthernet0/1", "TECH:FastEthernet0"],
  ],
  plan: {
    columns: ["Device", "Interface", "Address", "Default gateway"],
    rows: [
      ["SITE", "Gi0/0", "10.17.1.1/24", ""],
      ["SITE", "Gi0/1", "10.17.2.1/24", ""],
      ["MON", "Gi0", "10.17.1.10/24", "10.17.1.1"],
      ["TECH", "Fa0", "10.17.2.10/24", "10.17.2.1"],
    ],
  },
  tasks: [
    {title: "Address the two networks", text: "Set the addresses and gateways in the plan. Bring both SITE interfaces up."},
    {title: "Start the server services", text: "On MON, enable NTP with `ntp master 3` and start the syslog receiver with `service syslog`. Use `show ntp` on MON to check the server's stratum and query count."},
    {title: "Set up timestamped logging", text: "On SITE, set the clock to 09:00 UTC on 6 May 2026. Enable the local log buffer, send informational and higher severity events to 10.17.1.10, and use date and time timestamps."},
    {title: "Generate link events", text: "Wait one second after configuring logging. Shut down SITE Gi0/1, wait another second and bring it back up. Leave Gi0/0 up so the router can deliver both events. Use `show logging` on SITE and `show syslog` on MON to compare the messages."},
    {title: "Query NTP from the technician PC", text: "On TECH, run `ntp query 10.17.1.10`. Use `show ntp` on MON to see the answered queries."},
    {title: "Synchronize the router", text: "Set MON to 09:30 UTC on 6 May 2026. On SITE, run `ntp server 10.17.1.10` in configuration mode. Wait ten seconds, then check `show ntp status` and `show clock`."},
  ],
  answer: {
    MON: `
      interface GigabitEthernet0
       ip address 10.17.1.10 255.255.255.0
      ip default-gateway 10.17.1.1
      clock set 09:30:00 6 May 2026
      ntp master 3
      service syslog`,
    TECH: `
      interface fa0
       ip address 10.17.2.10 255.255.255.0
      ip default-gateway 10.17.2.1`,
    SITE: `
      interface g0/0
       ip address 10.17.1.1 255.255.255.0
       no shutdown
      interface g0/1
       ip address 10.17.2.1 255.255.255.0
       no shutdown
       exit
      clock set 09:00:00 6 May 2026
      logging buffered
      logging trap informational
      logging host 10.17.1.10
      service timestamps log datetime
      do wait 1
      interface g0/1
       shutdown
       do wait 1
       no shutdown
       exit
      ntp server 10.17.1.10`,
  },
  practice: [
    {type: "ping", task: 1, text: "TECH can reach the management server", from: "TECH", to: "10.17.1.10", hint: "Check that both router ports are on."},
    {type: "config", task: 2, text: "MON answers time requests", device: "MON", line: "ntp master 3", hint: "Turn the time service on."},
    {type: "config", task: 6, text: "SITE takes its time from MON", device: "SITE", line: "ntp server 10.17.1.10", hint: "Name the server on the router."},
    {type: "config", task: 3, text: "SITE sends its log messages to MON", device: "SITE", line: "logging host 10.17.1.10", hint: "Name the collector on the router."},
    {type: "config", task: 3, text: "SITE stamps log messages with the date and time", device: "SITE", line: "service timestamps log datetime", hint: "Look at the timestamp settings."},
    {type: "config", task: 2, text: "MON receives syslog messages", device: "MON", line: "service syslog", hint: "Start the syslog service on MON."},
    {type: "port", task: 4, text: "SITE Gi0/1 is up again", device: "SITE", port: "g0/1", state: "up", hint: "Bring the port back up."},
    {type: "config", task: 6, text: "MON has its clock set", device: "MON", line: "clock set", hint: "Set the clock on MON."},
    {type: "config", task: 3, text: "SITE has its clock set", device: "SITE", line: "clock set", hint: "Set the clock on SITE."},
  ],
  checks: [
    ping("TECH", "10.17.1.10", "TECH can reach the management server after Gi0/1 comes back up."),
    {device: "TECH", command: "ntp query 10.17.1.10", expect: /answered: stratum 3/, says: "MON answers at stratum 3."},
    {device: "MON", command: "show ntp", expect: /NTP server at stratum 3; [1-9]\d* client quer/, says: "MON reports stratum 3 and has answered a query.", sample: false},
    {device: "SITE", command: "show logging", expect: [/Syslog servers: 10\.17\.1\.10/, /Timestamps: datetime/, /May\s+6\s+\d\d:\d\d:\d\d\.\d+: %LINK-5-CHANGED: Interface GigabitEthernet0\/1 is now administratively down/], says: "SITE shows the collector address, date and time timestamps, and a link-down event for Gi0/1."},
    {device: "MON", command: "show syslog", expect: [/<189>May\s+6 09:\d\d:\d\d SITE.*%LINK-5-CHANGED: Interface GigabitEthernet0\/1 is now administratively down/, /SITE.*%LINK-3-UPDOWN: Interface GigabitEthernet0\/1 is now up/], says: "MON received both Gi0/1 link events from SITE."},
    {device: "SITE", command: "show ntp status", wait: 10, expect: /synchronized at stratum 4/, says: "SITE follows MON at stratum 4."},
    {device: "SITE", command: "show clock", expect: /^2026-05-06T09:[3-5]\d:/, sample: false, says: "SITE shows MON's time in UTC."},
  ],
  troubleshooting: [
    "If MON receives no logs, check that syslog is running and that Gi0/0 stays up while you cycle Gi0/1.",
    "If no NTP query is counted, confirm the query source can reach MON and that NTP is enabled on MON.",
  ],
  further: ["Set the trap level to warnings, cycle Gi0/1 again and compare which new messages reach MON."],
};
