import {noPing, ping} from "./lib.mjs";

export default {
  id: "net-12-detect-port-scan",
  course: "NET",
  covers: ["security-devices", "specialized-devices", "scanners", "firewall-features"],
  topic: "Intrusion detection",
  title: "Detect a port scan",
  about: "Turn on the firewall's intrusion detector, scan a server from the internet and read the alert it raises.",
  minutes: 25,
  goal: "See what a port scan looks like from both sides: the scanner's list of open and filtered ports, and the firewall's alert.",
  scenario: "A web server sits in a DMZ behind a firewall. The firewall permits a wide range of ports to it, more than the server needs. A host on the internet will scan that range. The firewall's detector counts how many different ports one source tries in a few seconds and raises an alert when the count is too high.",
  roles: {FW: "Firewall", SCANNER: "Host on the internet", WEB: "Web server in the DMZ"},
  named: ["FW"],
  nodes: [
    {name: "FW", kind: "router", model: "FW"},
    {name: "SCANNER", kind: "host", model: "PC"},
    {name: "WEB", kind: "server", model: "SERVER"},
  ],
  links: [
    ["SCANNER:FastEthernet0", "FW:GigabitEthernet0/1"],
    ["WEB:GigabitEthernet0", "FW:GigabitEthernet0/2"],
  ],
  plan: {
    columns: ["Device", "Interface", "Address", "Default gateway", "Zone"],
    rows: [
      ["FW", "Gi0/1", "198.51.100.1/24", "", "outside"],
      ["FW", "Gi0/2", "10.60.2.1/24", "", "dmz"],
      ["SCANNER", "Fa0", "198.51.100.50/24", "198.51.100.1", ""],
      ["WEB", "Gi0", "10.60.2.10/24", "10.60.2.1", ""],
    ],
  },
  tasks: [
    {title: "Set up the firewall and the server", text: "Address the devices from the plan. Put Gi0/1 in zone outside and Gi0/2 in zone dmz. On WEB start a web service on port 80 and an echo service on port 22. Permit TCP from outside to the web server's ports 20 to 90.", hint: "On FW, in configuration mode: `policy outside to dmz permit tcp any 10.60.2.10:20-90`. Type ? after a word to see what can follow."},
    {title: "Turn on the detector", text: "On FW turn on the intrusion detector and set it to raise an alert when one source tries 8 different ports of a host within the default 10 seconds.", hint: "`ids`, then `ids threshold 8`."},
    {title: "Scan the server", text: "On SCANNER, scan ports 20 to 90 of the web server and read the result. Open ports accepted a connection, closed ports refused it and filtered ports gave no answer.", hint: "`portscan 10.60.2.10 20-90`."},
    {title: "Read the alert", text: "On FW show the alerts. Find the source, the target and how many ports the detector had counted when it fired."},
    {title: "Scan a port the policy does not permit", text: "Scan port 443 and compare it with the closed ports in the first scan. A refused port answers; a port the firewall drops does not."},
  ],
  answer: {
    FW: `
      interface g0/1
       ip address 198.51.100.1 255.255.255.0
       zone outside
       no shutdown
      interface g0/2
       ip address 10.60.2.1 255.255.255.0
       zone dmz
       no shutdown
      exit
      policy outside to dmz permit tcp any 10.60.2.10:20-90
      ids
      ids threshold 8`,
    SCANNER: `
      interface fa0
       ip address 198.51.100.50 255.255.255.0
      ip default-gateway 198.51.100.1`,
    WEB: `
      interface GigabitEthernet0
       ip address 10.60.2.10 255.255.255.0
      ip default-gateway 10.60.2.1
      service tcp-http 80
      service tcp-echo 22`,
  },
  practice: [
    {type: "connect", task: 1, text: "The scanner can reach port 80 of the web server", from: "SCANNER", to: "10.60.2.10", port: 80, hint: "Permit the listed range from outside to the DMZ."},
    {type: "connect", task: 1, text: "The scanner can reach port 22 of the web server", from: "SCANNER", to: "10.60.2.10", port: 22, hint: "The listed range includes port 22."},
    {type: "connect", task: 1, text: "The firewall lets port 20 through to the web server", from: "SCANNER", to: "10.60.2.10", port: 20, refusal: true, hint: "Permit the whole listed range, also the ports where nothing is running."},
    {type: "connect", task: 1, text: "The firewall lets port 90 through to the web server", from: "SCANNER", to: "10.60.2.10", port: 90, refusal: true, hint: "Permit the whole listed range, also the ports where nothing is running."},
    {type: "connect", task: 5, text: "Port 443 is blocked", from: "SCANNER", to: "10.60.2.10", port: 443, reach: false, refusal: true, hint: "The policy covers only the range in the task."},
    {type: "connect", task: 1, text: "Port 19, just below the range, is blocked", from: "SCANNER", to: "10.60.2.10", port: 19, reach: false, refusal: true, hint: "The range in the task starts at port 20."},
    {type: "connect", task: 1, text: "Port 91, just above the range, is blocked", from: "SCANNER", to: "10.60.2.10", port: 91, reach: false, refusal: true, hint: "The range in the task ends at port 90."},
    {type: "ping", task: 5, text: "Ping to the web server is blocked", from: "SCANNER", to: "10.60.2.10", reach: false, hint: "The policy permits only TCP."},
    {type: "config", task: 2, text: "The firewall watches for port scans", device: "FW", line: "ids", hint: "Turn detection on."},
    {type: "config", task: 2, text: "The alert comes after 8 ports", device: "FW", line: "ids threshold 8", hint: "Set the threshold."},
    {type: "config", task: 1, text: "WEB runs an echo service on port 22", device: "WEB", line: "service tcp-echo 22", hint: "Start the service on WEB."},
    {type: "config", task: 1, text: "FW g0/1 is in zone outside", device: "FW", under: "interface g0/1", line: "zone outside", hint: "Set the zone."},
  ],
  checks: [
    {device: "FW", command: "show ids alerts", expect: [/No alerts/, /Detector on: 8 different/], says: "The detector is on and has seen nothing yet."},
    {device: "SCANNER", command: "portscan 10.60.2.10 20-90", expect: [/open\s+22,80/, /closed\s+20-21,23-79,81-90/], says: "Ports 22 and 80 are open and every other port from 20 to 90 is closed.", sample: true},
    {device: "FW", command: "show ids alerts", expect: [/port-scan\s+198\.51\.100\.50\s+10\.60\.2\.10\s+8\s+alert/], says: "The firewall raised a port-scan alert against 198.51.100.50 when it had counted 8 ports. Your time will differ: it is the network's clock when the scan ran."},
    {device: "SCANNER", command: "portscan 10.60.2.10 443", expect: [/filtered\s+443/, /Nothing answered/], says: "Port 443 is not permitted by the policy, so the firewall drops the connection and the scanner hears nothing."},
    noPing("SCANNER", "10.60.2.10", "The policy permits only TCP, so a ping to the web server gets no answer."),
  ],
  troubleshooting: [
    "If no alert appears, check that `ids` is on and the threshold is not higher than the number of ports scanned.",
    "If every port is filtered, check the outside to dmz policy and the zone of both firewall ports.",
  ],
  further: ["Run `ids mode block` on FW, scan again and then scan once more: after the alert the firewall drops everything from the scanner for a minute. `clear ids alerts` releases it."],
};
