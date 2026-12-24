import {noPing} from "./lib.mjs";

const encode = text => encodeURIComponent(JSON.stringify(text));

export default {
  id: "net-01-ports-and-services",
  course: "NET",
  topic: "Ports and services",
  covers: ["well-known-ports", "tcpip-suite", "firewall-features"],
  title: "Open only the ports a server needs",
  about: "Start four services on a server, then let a router pass only the TCP and UDP ports those services use.",
  minutes: 40,
  goal: "Match each service to its well-known port and see what happens to a request on a port the router does not allow.",
  scenario: "A school office server offers name lookup, time, and email. It also runs an FTP service that nobody in the office needs. A router sits between the office PC and the server. You open the ports the office needs and leave everything else closed.",
  roles: {R1: "Office router", OFFICE: "Office PC", SRV: "Office server"},
  nodes: [
    {name: "R1", kind: "router", model: "R2"},
    {name: "OFFICE", kind: "host", model: "PC"},
    {name: "SRV", kind: "server", model: "SERVER"},
  ],
  links: [
    ["OFFICE:FastEthernet0", "R1:GigabitEthernet0/0"],
    ["R1:GigabitEthernet0/1", "SRV:GigabitEthernet0"],
  ],
  plan: {
    columns: ["Device", "Interface", "Address", "Default gateway"],
    rows: [
      ["R1", "Gi0/0", "10.50.1.1/24", ""],
      ["R1", "Gi0/1", "10.50.2.1/24", ""],
      ["OFFICE", "Fa0", "10.50.1.10/24", "10.50.1.1"],
      ["SRV", "Gi0", "10.50.2.10/24", "10.50.2.1"],
    ],
  },
  tasks: [
    {title: "Address the network", text: "Set the addresses and gateways from the plan and bring up both router ports."},
    {title: "Start the services", text: "On SRV, answer DNS questions for `www.lab.test`, answer time queries with `ntp master 3`, start the FTP service with user `staff` and password `lab50`, and start the mail service with the mailbox `bob@lab.test` and password `mail50`."},
    {title: "Match services to ports", text: "DNS uses UDP 53, NTP uses UDP 123, SMTP (sending mail) uses TCP 25, POP3 (reading mail) uses TCP 110, and FTP commands use TCP 21. On R1, create the extended list OFFICE-IN with one rule for each of the four services the office needs, from the office subnet 10.50.1.0/24 to SRV. Leave FTP out. Apply the list inbound on Gi0/0.", hint: "A rule looks like `permit udp 10.50.1.0/24 10.50.2.10:53`. A list drops anything its rules do not permit."},
    {title: "Test each port", text: "From OFFICE run `nslookup www.lab.test 10.50.2.10` and `ntp query 10.50.2.10`, then send a message to `bob@lab.test` and read it back. Try `ftp` and `ping` to SRV: both should fail. Run `show access-lists` on R1 and read which rules counted matches."},
  ],
  answer: {
    R1: `
      ip access-list extended OFFICE-IN
       permit udp 10.50.1.0/24 10.50.2.10:53
       permit udp 10.50.1.0/24 10.50.2.10:123
       permit tcp 10.50.1.0/24 10.50.2.10:25
       permit tcp 10.50.1.0/24 10.50.2.10:110
       exit
      interface g0/0
       ip address 10.50.1.1 255.255.255.0
       ip access-group OFFICE-IN in
       no shutdown
      interface g0/1
       ip address 10.50.2.1 255.255.255.0
       no shutdown`,
    OFFICE: `
      interface fa0
       ip address 10.50.1.10 255.255.255.0
      ip default-gateway 10.50.1.1`,
    SRV: `
      interface gi0
       ip address 10.50.2.10 255.255.255.0
      ip default-gateway 10.50.2.1
      ip dns server
      ip host www.lab.test 10.50.2.10
      ntp master 3
      service ftp
      ftp user staff lab50
      service mail
      mail user bob@lab.test mail50`,
  },
  practice: [
    {type: "lookup", task: 2, text: "OFFICE can look up www.lab.test", from: "OFFICE", name: "www.lab.test", server: "10.50.2.10", hint: "DNS uses UDP, and the server needs the record."},
    {type: "connect", task: 3, text: "Mail can be sent to the server", from: "OFFICE", to: "10.50.2.10", port: 25, hint: "The router has to permit that port."},
    {type: "connect", task: 3, text: "Mail can be read from the server", from: "OFFICE", to: "10.50.2.10", port: 110, hint: "The router has to permit that port."},
    {type: "connect", task: 4, text: "File transfer is blocked", from: "OFFICE", to: "10.50.2.10", port: 21, reach: false, hint: "Leave this port out of the list."},
    {type: "ping", task: 4, text: "Ping is blocked", from: "OFFICE", to: "10.50.2.10", reach: false, hint: "Permit only the services in the task."},
    {type: "address", task: 1, text: "R1 g0/1 has its address", device: "R1", port: "g0/1", address: "10.50.2.1/24", hint: "Use the address in the plan."},
    {type: "config", task: 2, text: "SRV answers time queries at stratum 3", device: "SRV", line: "ntp master 3", hint: "Start NTP on SRV."},
    {type: "config", task: 2, text: "SRV runs FTP", device: "SRV", line: "service ftp", hint: "Start FTP on SRV."},
    {type: "config", task: 2, text: "SRV has the FTP user staff", device: "SRV", line: "ftp user staff", hint: "Add the account."},
    {type: "config", task: 2, text: "SRV has a mailbox for Bob", device: "SRV", line: "mail user bob@lab.test", hint: "Add the mailbox."},
    {type: "config", task: 3, text: "OFFICE-IN permits time queries", device: "R1", under: "ip access-list OFFICE-IN", line: "permit udp 10.50.1.0/24 10.50.2.10:123", hint: "NTP uses UDP 123."},
  ],
  checks: [
    {device: "OFFICE", command: "nslookup www.lab.test 10.50.2.10", expect: "Address: 10.50.2.10", says: "DNS answers on UDP 53."},
    {device: "OFFICE", command: "ntp query 10.50.2.10", expect: /answered: stratum 3/, says: "NTP answers on UDP 123."},
    {device: "OFFICE", command: `mail send 10.50.2.10 ann@lab.test bob@lab.test ${encode("Ports")} ${encode("Open.")}`, expect: "Message sent", says: "SMTP is accepted on TCP 25."},
    {device: "OFFICE", command: "mail receive 10.50.2.10 bob@lab.test mail50", expect: ["Subject: Ports", "Open."], says: "POP3 is accepted on TCP 110."},
    {device: "OFFICE", command: "ftp 10.50.2.10 passive staff lab50 ls", expect: "unreachable", says: "The router drops the FTP request on TCP 21, though the FTP service is running."},
    noPing("OFFICE", "10.50.2.10", "ICMP is not in the list, so ping is dropped."),
    {device: "R1", command: "show access-lists", expect: [/udp 10\.50\.1\.0 0\.0\.0\.255 host 10\.50\.2\.10 eq 53 \([1-9]\d* match/, /udp 10\.50\.1\.0 0\.0\.0\.255 host 10\.50\.2\.10 eq 123 \([1-9]\d* match/, /tcp 10\.50\.1\.0 0\.0\.0\.255 host 10\.50\.2\.10 eq 25 \([1-9]\d* match/, /tcp 10\.50\.1\.0 0\.0\.0\.255 host 10\.50\.2\.10 eq 110 \([1-9]\d* match/], says: "Each of the four rules has counted matches; FTP has no rule.", sample: false},
  ],
  troubleshooting: [
    "If a service fails, ping is not a useful test here because the list drops it. Check the port in that service's rule and the address of SRV.",
    "If every test fails, check that the list is applied inbound on Gi0/0 and not outbound.",
  ],
  further: ["Add a rule for FTP and repeat the `ftp` check. Listing files may still fail, because FTP sends them over a second connection. Then read the rule's match count."],
};
