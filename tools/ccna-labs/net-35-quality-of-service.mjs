import {ping} from "./lib.mjs";
import {Network} from "../../engine/src/network.js";

const phone = name => ({name, kind: "host", model: "IP-PHONE"});
const nodes = [
  {name: "R1", kind: "router", model: "R2"}, {name: "R2", kind: "router", model: "R2"},
  phone("PH1"), phone("PH2"),
  {name: "PC1", kind: "host", model: "PC"},
  {name: "SERVER", kind: "server", model: "SERVER"},
];
const links = [
  ["R1:Serial0/1/0", "R2:Serial0/1/0", 1, {cable: "serial", dce: "R1:Serial0/1/0"}],
  ["PH1:FastEthernet0", "R1:GigabitEthernet0/0"],
  ["PC1:FastEthernet0", "PH1:FastEthernet1"],
  ["PH2:FastEthernet0", "R2:GigabitEthernet0/0"],
  ["SERVER:GigabitEthernet0", "R2:GigabitEthernet0/1"],
];
// A phone's address is fixed by its place in the list of devices (engine/src/macs.js).
const built = Network.fromSpec({version: 1, nodes: structuredClone(nodes), links: structuredClone(links)});
const dotted = name => built.node(name).ifaces.FastEthernet0.mac.replace(/:/g, "").match(/.{4}/g).join(".");

const port = (name, address, more = "") => `
      interface ${name}
       ip address ${address} 255.255.255.0
       no shutdown${more}`;
const host = (name, address, gateway) => `
      interface ${name}
       ip address ${address} 255.255.255.0
      ip default-gateway ${gateway}`;
const pool = (network, gateway) => `
      ip dhcp pool VOICE
       network ${network} 255.255.255.0
       default-router ${gateway}
       option 150 ip 10.35.1.1`;

export default {
  id: "net-35-quality-of-service",
  course: "NET",
  topic: "Quality of service",
  covers: ["unified-communications"],
  title: "Put a phone call ahead of a download",
  about: "A download fills a 128 kbit/s line between two offices. Measure what it does to a phone call and a ping, add a policy, and measure again.",
  minutes: 30,
  goal: "Sort packets into classes, give voice priority on a slow line, and show the difference in numbers.",
  scenario: "Two offices are joined by a 128 kbit/s serial line between R1 and R2. Each office has an IP phone, and R1 manages the calls. A PC behind the first phone uses a server in the second office. Addresses, routes, DHCP and the phone numbers are set up already: PH1 is line 1001 and PH2 is line 1002.",
  startNote: "Every device is cabled and configured. No quality of service is set.",
  roles: {R1: "Office 1 router and call manager", R2: "Office 2 router", PH1: "Phone in office 1", PH2: "Phone in office 2", PC1: "PC behind PH1", SERVER: "Server in office 2"},
  nodes,
  links,
  layout: {PH1: {x: 140, y: 120}, PC1: {x: 140, y: 280}, R1: {x: 340, y: 160}, R2: {x: 560, y: 160}, PH2: {x: 760, y: 80}, SERVER: {x: 760, y: 260}},
  plan: {
    columns: ["Device", "Interface", "Address"],
    rows: [["R1", "Gi0/0", "10.35.1.1/24"], ["R1", "Se0/1/0", "10.35.0.1/30"], ["R2", "Se0/1/0", "10.35.0.2/30"],
      ["R2", "Gi0/0", "10.35.2.1/24"], ["R2", "Gi0/1", "10.35.3.1/24"], ["PC1", "Fa0", "10.35.1.50/24"], ["SERVER", "Gi0", "10.35.3.10/24"]],
  },
  start: {
    R1: `
      hostname R1${port("gi0/0", "10.35.1.1")}
      interface s0/1/0
       ip address 10.35.0.1 255.255.255.252
       clock rate 128000
       no shutdown
      exit
      ip route 10.35.2.0 255.255.255.0 10.35.0.2
      ip route 10.35.3.0 255.255.255.0 10.35.0.2${pool("10.35.1.0", "10.35.1.1")}
      telephony-service
       max-ephones 2
       max-dn 2
       ip source-address 10.35.1.1 port 2000
      ephone-dn 1
       number 1001
      ephone-dn 2
       number 1002
      ephone 1
       mac-address ${dotted("PH1")}
       button 1:1
      ephone 2
       mac-address ${dotted("PH2")}
       button 1:2`,
    R2: `
      hostname R2${port("gi0/0", "10.35.2.1")}${port("gi0/1", "10.35.3.1")}
      interface s0/1/0
       ip address 10.35.0.2 255.255.255.252
       no shutdown
      exit
      ip route 10.35.1.0 255.255.255.0 10.35.0.1${pool("10.35.2.0", "10.35.2.1")}`,
    PC1: host("fa0", "10.35.1.50", "10.35.1.1"),
    SERVER: host("gi0", "10.35.3.10", "10.35.3.1"),
  },
  faults: [
    "R2 sends everything over the serial line in one queue, so a download drops the voice of a call.",
    "Pings wait in the same queue behind the download and are not answered.",
  ],
  tasks: [
    {title: "Measure the quiet line", text: "Wait half a minute for the phones to register (`show ephone` on R1). On PC1 run `ping 10.35.3.10` and note the times. Open PH1, choose the Phone tab, call 1002, answer on PH2, talk for about 20 seconds and hang up. Run `show phone` on PH1 and note the loss and delay."},
    {title: "Start the download", text: "On SERVER run `traffic 10.35.1.50 rate 200kbit`: it sends more than the line can carry. Wait 10 seconds, then ping and call again. Which pings are answered, and what does `show phone` on PH1 say now?"},
    {title: "Sort the traffic into classes", text: "The download fills the line from office 2 to office 1, so the policy belongs on R2. The phones mark their voice DSCP EF and their call signalling CS3. On R2 type `class-map match-any VOICE`, then `match ip dscp ef`. Do the same for SIGNAL (`match ip dscp cs3`) and PING (`match protocol icmp`)."},
    {title: "Write the policy and use it", text: "On R2 create `policy-map WAN`. Give VOICE `priority 16`, SIGNAL `bandwidth 8` and PING `bandwidth 16`; everything else stays in class-default. Put it on the serial port with `service-policy output WAN`.", hint: "These phones send fewer voice packets than real ones, about 9 kbit/s for one call, so 16 kbit/s is enough here."},
    {title: "Measure again", text: "With the download still running, ping and call once more. Then run `show policy-map interface` on R2: which classes lose packets, and which lose none? Stop the stream with `no traffic` on SERVER."},
  ],
  answer: {
    R2: `
      class-map match-any VOICE
       match ip dscp ef
      class-map match-any SIGNAL
       match ip dscp cs3
      class-map match-any PING
       match protocol icmp
      policy-map WAN
       class VOICE
        priority 16
       class SIGNAL
        bandwidth 8
       class PING
        bandwidth 16
      interface s0/1/0
       service-policy output WAN`,
  },
  practice: [
    {type: "config", task: 3, text: "VOICE picks its packets", device: "R2", under: "class-map VOICE", line: "match ip dscp ef", exact: true, only: true, hint: "The phones mark their voice."},
    {type: "config", task: 3, text: "SIGNAL picks its packets", device: "R2", under: "class-map SIGNAL", line: "match ip dscp cs3", exact: true, only: true, hint: "The phones mark their call signalling too."},
    {type: "config", task: 3, text: "PING picks its packets", device: "R2", under: "class-map PING", line: "match protocol icmp", exact: true, only: true, hint: "Ping is carried by ICMP."},
    {type: "config", task: 4, text: "The policy has the class VOICE", device: "R2", under: "policy-map WAN", line: "class VOICE", hint: "Voice needs a class in the policy."},
    {type: "config", task: 4, text: "Voice goes first, up to 16 kbit/s", device: "R2", under: "policy-map WAN > class VOICE", line: "priority 16", hint: "Voice cannot wait, so it gets priority."},
    {type: "config", task: 4, text: "The policy has the class SIGNAL", device: "R2", under: "policy-map WAN", line: "class SIGNAL", hint: "Call signalling needs its own share."},
    {type: "config", task: 4, text: "Signalling is kept 8 kbit/s", device: "R2", under: "policy-map WAN > class SIGNAL", line: "bandwidth 8", hint: "Call signalling is small."},
    {type: "config", task: 4, text: "The policy has the class PING", device: "R2", under: "policy-map WAN", line: "class PING", hint: "Pings need their own share."},
    {type: "config", task: 4, text: "Ping is kept 16 kbit/s", device: "R2", under: "policy-map WAN > class PING", line: "bandwidth 16", hint: "This is the share for pings."},
    {type: "config", task: 4, text: "The serial port uses the policy on the way out", device: "R2", under: "interface s0/1/0", line: "service-policy output WAN", hint: "The download leaves R2 by its serial port."},
    {type: "call", task: 5, text: "PH1 can call PH2", from: "PH1", to: "PH2", number: "1002", hint: "Both phones must show as registered in `show ephone`."},
  ],
  checks: [
    {device: "R1", command: "show ephone", wait: 60, expect: [/1001/, /1002/, /registered/i], says: "Both phones are registered, each with its number."},
    {device: "SERVER", command: "traffic 10.35.1.50 rate 200kbit", expect: /^$/, silent: true, says: "The download starts."},
    {device: "PC1", command: "ping 10.35.3.10", wait: 15, expect: /[1-9]\d* answered/, says: "Pings are answered while the download runs."},
    {device: "PH1", command: "call 1002", expect: /1002/, says: "PH1 is calling line 1002."},
    {device: "PH2", command: "answer", wait: 2, expect: /1001/, says: "PH2 takes the call from 1001."},
    {device: "PH1", command: "hangup", wait: 30, expect: /You hung up/, says: "The call ends."},
    {device: "PH1", command: "show phone", wait: 5, expect: /loss 0 %/, says: "The voice from PH2 arrived complete, although the line was full."},
    {device: "R2", command: "show policy-map interface", expect: [/VOICE\s+priority 16/, /class-default/], says: "Only class-default loses packets."},
    {device: "SERVER", command: "no traffic", expect: /^$/, silent: true, says: "The download stops."},
  ],
  troubleshooting: [
    "If the counters of a class stay at 0, check its match line on R2 with `show class-map`.",
    "If the call is still poor, check that the policy is on R2, on the serial port, and in the output direction: `show policy-map interface` on R2.",
    "A port with no line rate never makes anything wait, so priority does nothing there. The LAN ports of these routers are like that.",
  ],
  further: [
    "Remove the PING class from the policy and ping again. Are the pings still answered? Read Waiting for class-default in `show policy-map interface`: each of those packets is about 1000 bytes on a 128 kbit/s line. How long is a ping's reply behind them, and how does that compare with the 2 seconds a ping waits?",
    "Add `police 32000` to class-default. What changes in the queue drops and the over rate column?",
  ],
};
