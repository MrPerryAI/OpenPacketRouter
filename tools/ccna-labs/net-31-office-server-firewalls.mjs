import {noPing} from "./lib.mjs";

const addr = (port, address, gateway) => `
  interface ${port}
   ip address ${address} 255.255.255.0
  exit
  ip default-gateway ${gateway}`;

const ONLY_WEB = {type: "config", task: 2, text: "FW permits only the web page from the internet", device: "FW", absent: true, quiet: true, hint: "`show firewall policy` on FW: does a rule from outside allow more than one port of one computer?"};

export default {
  id: "net-31-office-server-firewalls",
  course: "NET",
  topic: "Firewalls and intrusion prevention",
  covers: ["security-devices", "firewall-features"],
  title: "Protect an office server with two firewalls",
  about: "Narrow a network firewall, turn on intrusion prevention, and give a server its own firewall against the computers beside it.",
  minutes: 40,
  startNote: "Every device is cabled and configured, but nothing yet protects the server.",
  goal: "Let each person reach only the service they need on the office server, and shut out a computer that scans it.",
  scenario: "An insurance office keeps one server, SERVER. It shows the office's public web page, holds files that only the administrator's computer, ADMIN, moves by FTP, and still runs an old test service (port 7) that nobody needs. The other staff use STAFF. The firewall FW stands between the office and the internet, where OUTSIDE is some stranger's computer. At present FW lets everything from the internet in, and SERVER accepts anything from anyone.",
  roles: {FW: "Network firewall", SW1: "Office switch", SERVER: "Office server", ADMIN: "Administrator's computer", STAFF: "Staff computer", OUTSIDE: "Computer on the internet"},
  nodes: [
    {name: "FW", kind: "router", model: "FW"},
    {name: "SW1", kind: "switch", model: "S8"},
    {name: "SERVER", kind: "server", model: "SERVER"},
    {name: "ADMIN", kind: "host", model: "PC"},
    {name: "STAFF", kind: "host", model: "PC"},
    {name: "OUTSIDE", kind: "host", model: "PC"},
  ],
  links: [
    ["OUTSIDE:FastEthernet0", "FW:GigabitEthernet0/1"],
    ["FW:GigabitEthernet0/2", "SW1:GigabitEthernet0/1"],
    ["SERVER:GigabitEthernet0", "SW1:FastEthernet0/1"],
    ["ADMIN:FastEthernet0", "SW1:FastEthernet0/2"],
    ["STAFF:FastEthernet0", "SW1:FastEthernet0/3"],
  ],
  layout: {OUTSIDE: {x: 90, y: 200}, FW: {x: 260, y: 200}, SW1: {x: 430, y: 200}, SERVER: {x: 620, y: 90}, ADMIN: {x: 620, y: 220}, STAFF: {x: 620, y: 350}},
  plan: {
    columns: ["Device", "Address", "Zone on FW"],
    rows: [
      ["FW Gi0/1", "198.51.100.1/24", "outside"],
      ["FW Gi0/2", "10.31.1.1/24", "inside"],
      ["SERVER", "10.31.1.10/24", ""],
      ["ADMIN", "10.31.1.5/24", ""],
      ["STAFF", "10.31.1.20/24", ""],
      ["OUTSIDE", "198.51.100.50/24", ""],
    ],
  },
  start: {
    SW1: "hostname SW1",
    FW: `
      hostname FW
      interface g0/1
       ip address 198.51.100.1 255.255.255.0
       zone outside
       no shutdown
      interface g0/2
       ip address 10.31.1.1 255.255.255.0
       zone inside
       no shutdown
      exit
      policy inside to outside permit ip any any
      policy outside to inside permit ip any any`,
    SERVER: `${addr("GigabitEthernet0", "10.31.1.10", "10.31.1.1")}
      service tcp-http 80
      http page / Welcome
      service tcp-echo 7
      service ftp
      ftp user admin Files-31
      ftp file rates.txt %22Rates%22`,
    ADMIN: addr("fa0", "10.31.1.5", "10.31.1.1"),
    STAFF: addr("fa0", "10.31.1.20", "10.31.1.1"),
    OUTSIDE: addr("fa0", "198.51.100.50", "198.51.100.1"),
  },
  faults: [
    "FW permits everything from the internet. Permit only TCP port 80 to SERVER.",
    "FW has no intrusion detector. Turn it on in block mode.",
    "SERVER accepts anything from the other office computers. Give it its own firewall: web for everyone, FTP from ADMIN only, everything else blocked.",
  ],
  tasks: [
    {title: "See what is open", text: "A switch port needs about half a minute after the lab opens before it carries traffic: press +60 s below the map first. Then from OUTSIDE run `portscan 10.31.1.10 1-100`, and from STAFF the same. Note which ports are open to each."},
    {title: "Narrow the network firewall", text: "On FW replace the rule that lets everything in from outside: the internet may reach SERVER's web page and nothing else. Staff must still be able to reach the internet.", hint: "`show firewall policy` lists the rules. `no policy outside to inside` removes all rules for traffic coming in from outside. The firewall then drops every new connection from outside; replies to connections from inside still come in."},
    {title: "Turn on intrusion prevention", text: "On FW turn on the intrusion detector and have it block a source that scans, not only report it.", hint: "Type `ids ?` in configuration mode."},
    {title: "Give the server its own firewall", text: "FW never sees traffic between two office computers. On SERVER write rules so that any computer may open the web page, only ADMIN may use FTP (in active mode, account `admin`, password `Files-31`), and nothing else gets in, the test service included. Then turn the firewall on.", hint: "Decide what happens to traffic that no rule matches. Type `firewall ?`."},
    {title: "Test from three places", text: "Run `portscan 10.31.1.10 1-100` again from STAFF, then from ADMIN. On ADMIN check that the files can still be listed with `ftp 10.31.1.10 active admin Files-31 ls`. From OUTSIDE scan last, then run **show ids alerts** on FW and try `browse 10.31.1.10` on OUTSIDE. Read the rule counts with `show firewall` on SERVER."},
  ],
  answer: {
    FW: `
      no policy outside to inside
      policy outside to inside permit tcp any 10.31.1.10:80
      ids
      ids mode block`,
    SERVER: `
      firewall allow in tcp port 80
      firewall allow in tcp port 21 from 10.31.1.5
      firewall default block
      firewall on`,
  },
  practice: [
    {type: "connect", task: 2, text: "The internet can still reach the web page", from: "OUTSIDE", to: "10.31.1.10", port: 80, hint: "The public page must stay public."},
    {type: "connect", task: 2, text: "The internet cannot reach the file service", from: "OUTSIDE", to: "10.31.1.10", port: 21, reach: false, hint: "Only the web page is for the public."},
    {type: "ping", task: 2, text: "The internet cannot reach the staff computer", from: "OUTSIDE", to: "10.31.1.20", reach: false, hint: "Which rule lets this in from outside?"},
    {type: "connect", task: 2, text: "The internet gets no answer from the staff computer's ports", from: "OUTSIDE", to: "10.31.1.20", port: 445, reach: false, refusal: true, hint: "A refusal still means the traffic got through. Which rule from outside lets it in?"},
    {type: "connect", task: 2, text: "The internet gets no answer from the staff computer's web port", from: "OUTSIDE", to: "10.31.1.20", port: 80, reach: false, refusal: true, hint: "The public rule is for one computer."},
    // The server's own firewall hides a rule on FW that is too wide, so the rules are read as well.
    ...["ip", "udp", "icmp", "tcp any 10.31.1.10:7", "tcp any 10.31.1.10:21"].map(line => ({...ONLY_WEB, line: `policy outside to inside permit ${line}`})),
    ...["10.31.1.10", "10.31.1.10/32"].map(to => ({...ONLY_WEB, line: `policy outside to inside permit tcp any ${to}`, exact: true})),
    ...["STAFF", "ADMIN"].map(from => ({type: "ping", task: 2, text: `${from} can still reach the internet`, from, to: "198.51.100.50", hint: "Leave the rules from inside to outside."})),
    {type: "web", task: 4, text: "The web page still says Welcome", from: "STAFF", url: "10.31.1.10", result: "the page loads", contains: "Welcome", hint: "The page itself was already working."},
    {type: "file", task: 4, text: "The server still holds the rates file", device: "SERVER", name: "rates.txt", hint: "Protect the files; do not remove them."},
    {type: "config", task: 4, text: "The administrator's FTP account is still there", device: "SERVER", line: "ftp user admin", hint: "Protect the service; do not remove the account."},
    {type: "connect", task: 4, text: "Nothing else on the server answers", from: "STAFF", to: "10.31.1.10", port: 8080, reach: false, refusal: true, hint: "A port nobody uses should not even refuse."},
    {type: "config", task: 3, text: "FW blocks a computer that scans", device: "FW", line: "ids mode block", exact: true, hint: "Reporting is not the same as stopping."},
    {type: "connect", task: 4, text: "Staff can still open the web page", from: "STAFF", to: "10.31.1.10", port: 80, hint: "The server's own firewall has to let the web page through."},
    {type: "connect", task: 4, text: "Staff cannot use FTP", from: "STAFF", to: "10.31.1.10", port: 21, reach: false, hint: "Name the one computer that may."},
    {type: "connect", task: 4, text: "The administrator can still use FTP", from: "ADMIN", to: "10.31.1.10", port: 21, hint: "Check the address in your rule."},
    ...["STAFF", "ADMIN"].map(from => ({type: "connect", task: 4, text: `${from} cannot reach the test service`, from, to: "10.31.1.10", port: 7, reach: false, hint: "What happens to traffic that no rule matches?"})),
  ],
  checks: [
    {device: "STAFF", command: "portscan 10.31.1.10 7,21,80", expect: [/open\s+80/, /filtered\s+7,21/], says: "Staff reach the web page and nothing else."},
    {device: "ADMIN", command: "portscan 10.31.1.10 7,21,80", expect: [/open\s+21,80/, /filtered\s+7/], says: "The administrator reaches the web page and FTP."},
    {device: "FW", command: "show firewall policy", expect: /10\.31\.1\.10:80/, reject: /From outside to inside[\s\S]*permit ip any any/, says: "From outside, only the web page is permitted.", sample: false},
    noPing("OUTSIDE", "10.31.1.20", "The internet cannot reach the staff computer."),
    {device: "OUTSIDE", command: "portscan 10.31.1.20 445", expect: /filtered\s+445/, says: "A connection from the internet to an office computer gets no answer at all."},
    {device: "OUTSIDE", command: "portscan 10.31.1.10 1-100", expect: /filtered/, reject: /open\s+.*21/, says: "The scan from the internet learns next to nothing.", sample: false},
    {device: "FW", command: "show ids alerts", expect: /port-scan\s+198\.51\.100\.50[^\n]*block/, says: "FW names the scanning computer and has blocked it."},
    {device: "OUTSIDE", command: "browse 10.31.1.10", expect: /Could not open the page/, says: "For a minute after the scan, even the web page is closed to that computer.", sample: false},
  ],
  troubleshooting: [
    "ADMIN cannot use FTP: check the address in the rule, and that no blocking rule stands above it.",
    "OUTSIDE cannot open the page before any scan: check the address and port in the rule from outside to inside. After a scan the block lasts a minute; `clear ids alerts` on FW lifts it at once.",
  ],
  further: ["Try `ftp 10.31.1.10 passive admin Files-31 ls` on ADMIN. It fails with SERVER's firewall on: find out which side opens the second connection in each mode.", "Change SERVER's rules so that STAFF may ping it and no other computer may. Which command shows how many packets each rule has matched?"],
};
