import {ping} from "./lib.mjs";

const hosts = ["DESK", "LOCAL", "ENTRY", "RED", "GOLD"];
const ip = ["10.34.10.8", "10.34.20.8", "10.34.20.10", "10.34.20.11", "10.34.20.12"];
const port = i => i < 2 ? "FastEthernet0" : "GigabitEthernet0";
const gateway = vlan => "10.34."+vlan+".1";
const access = hosts.map((_,i) => `interface g1/0/${i+1}
 switchport mode access
 switchport access vlan ${i ? 20 : 10}`).join("\n");
const settings = hosts.map((name,i) => [name, `interface ${port(i)}
 ip address ${ip[i]} 255.255.255.0
 exit
 ip default-gateway ${gateway(i ? 20 : 10)}` + (i >= 3 ? "\nservice tcp-http 80\nhttp page / "+name : "")]);
const members = ip.slice(3).map(addr => "balancer server "+addr);
const browse = (device, word) => ({device, command: "browse "+ip[2], expect: word, says: "One copy answers. Compare the label with the other reply."});

export default {
  id: "net-34-service-desk", course: "NET", topic: "Specialized devices",
  covers: ["specialized-devices"],
  title: "Pick the right device for two service tickets",
  minutes: 35,
  about: "Trace two failures at a ticket office. Choose where to restore network access and where to share web requests.",
  goal: "Keep the two VLANs separate. Let both desks use one booking address and see both page labels in turn.",
  scenario: "LOCAL can open both booking pages by number. DESK cannot open either. Even LOCAL gets no page at the advertised address. The team suggests a filtering proxy, a multilayer switch or a load balancer. For each ticket, write down what must happen to a packet and rule out one suggestion before changing anything.",
  roles: {HALL: "Counter and server connections", DESK: "Front counter", LOCAL: "Back counter", ENTRY: "Advertised booking address", RED: "Booking copy", GOLD: "Booking copy"},
  nodes: [{name: "HALL", kind: "switch", model: "L3-24"}, ...hosts.map((name,i) => ({name, kind: i < 2 ? "host" : "server", model: i < 2 ? "PC" : "SERVER"}))],
  links: hosts.map((name,i) => [name+":"+port(i), "HALL:GigabitEthernet1/0/"+(i+1)]),
  faults: ["The VLAN gateways and routing are missing.", "The shared address has no servers assigned."],
  start: {HALL: "hostname HALL\nno ip routing\nvlan 10\nvlan 20\n"+access, ...Object.fromEntries(settings)},
  answer: {HALL: `ip routing
    interface vlan10
     ip address 10.34.10.1 255.255.255.0
    interface vlan20
     ip address 10.34.20.1 255.255.255.0`, ENTRY: members.join("\n")},
  plan: {columns: ["Device", "Address", "VLAN", "Gateway"], rows: hosts.map((name,i) => [name,ip[i]+"/24",i ? "20" : "10",gateway(i ? 20 : 10)])},
  tasks: [
    {title: "Restore the front counter", text: "Wait 40 seconds. Try `ping 10.34.20.11` from each desk. On HALL read `show vlan brief` and `show ip interface brief`. Compare the ports and gateway addresses with the plan. Choose which device can forward packets between the two networks. Bring both gateways into service there and enable forwarding. Keep all port assignments. Repeat the pings. Both desks should get replies.", hint: "A port can belong to the right VLAN even when that VLAN has no gateway. Use ? in configuration mode to explore interface and ip commands."},
    {title: "Restore the shared address", text: "From LOCAL try `browse 10.34.20.11`, `browse 10.34.20.12` and `browse 10.34.20.10`. Record the label or failure each time. Decide which machine should accept requests and pass each one to a working copy. Use configuration help (?) to find the service and add both copies. Leave the pages and client settings alone.", hint: "Start with the advertised address, 10.34.20.10. Look for a command that groups servers."},
    {title: "Test the whole trip", text: "From DESK run `browse 10.34.20.10` four times. Record the four labels in order. Either can come first. Expect four successful pages with alternating labels. Explain why a ping alone would miss a missing copy. Draw the path to each copy and mark where the two decisions happen.", hint: "If only one label appears, compare the two direct page tests with the list of servers at the shared address."},
  ],
  practice: [
    ...[10,20].map(vlan => ({type: "address", task: 1, device: "HALL", port: "vlan"+vlan, address: gateway(vlan)+"/24", text: "VLAN "+vlan+" has its planned gateway", hint: "Compare the gateway column with the list of interfaces."})),
    {type: "config", task: 1, device: "HALL", line: "no ip routing", absent: true, exact: true, text: "Forwarding between networks is on", hint: "Giving a device two addresses does not tell it to forward packets."},
    {type: "ping", task: 1, from: "DESK", to: ip[3], text: "DESK reaches RED", hint: "Check the return path through the server VLAN."},
    ...members.map((line,i) => ({type: "config", task: 2, device: "ENTRY", line, exact: true, text: hosts[i+3]+" can receive shared requests", hint: "Compare the list of destinations with the page addresses."})),
    {type: "web", task: 2, from: "LOCAL", url: ip[2], result: "the page loads", text: "LOCAL gets a page at the shared address", hint: "Test each copy directly before trying the shared number."},
    {type: "web", task: 3, from: "DESK", url: ip[2], result: "two visits get different pages", text: "Requests from one desk can reach both copies", hint: "Check whether the service keeps each client on one server."},
    {type: "web", task: 3, from: "DESK", url: ip[2], result: "the page loads", text: "DESK gets a page at the shared address", hint: "Check whether DESK can reach the advertised address by ping."},
  ],
  checks: [{...ping("DESK",ip[3]), wait: 40, sayWait: true}, browse("DESK","RED"), browse("DESK","GOLD")],
  troubleshooting: ["If LOCAL works and DESK fails, trace the reply back across the VLAN boundary.", "If the labels start in the opposite order, check whether someone else made a request first."],
  further: ["Which device would you choose if the next ticket asked you to block one web name? Explain what information it would need."],
};
