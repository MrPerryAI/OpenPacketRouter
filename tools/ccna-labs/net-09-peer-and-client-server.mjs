import {ping} from "./lib.mjs";

const encode = text => encodeURIComponent(JSON.stringify(text));

export default {
  named: ["SW1"],
  id: "net-09-peer-and-client-server",
  course: "NET",
  topic: "Logical topologies",
  covers: ["logical-topologies", "physical-topologies", "tcpip-suite"],
  title: "Share files peer to peer and from a server",
  about: "Serve one file from a PC and another from a server on the same star-shaped network, and see how the two logical designs differ.",
  minutes: 30,
  goal: "Tell the physical topology (a star around one switch) from the logical one (peer to peer, or client and server), and see what each depends on.",
  scenario: "A design studio cables every device to one switch: that is the physical topology, a star. How files move between the devices is the logical topology. Ana's PC shares her sketch directly with other PCs, as a peer. The studio's shared price list sits on a file server that every PC asks, as a client.",
  roles: {SW1: "Studio switch (centre of the star)", ANA: "Peer: shares sketch.txt", BEN: "Peer and client", CARA: "Client", SRV: "File server: holds prices.txt"},
  nodes: [
    {name: "SW1", kind: "switch", model: "S8"},
    {name: "ANA", kind: "host", model: "PC"},
    {name: "BEN", kind: "host", model: "PC"},
    {name: "CARA", kind: "host", model: "PC"},
    {name: "SRV", kind: "server", model: "SERVER"},
  ],
  links: [
    ["ANA:FastEthernet0", "SW1:FastEthernet0/1"],
    ["BEN:FastEthernet0", "SW1:FastEthernet0/2"],
    ["CARA:FastEthernet0", "SW1:FastEthernet0/3"],
    ["SRV:GigabitEthernet0", "SW1:FastEthernet0/4"],
  ],
  plan: {
    columns: ["Device", "Interface", "IPv4 address", "Serves"],
    rows: [
      ["ANA", "Fa0", "10.92.0.11/24", "sketch.txt, user `share`, password `peer92`"],
      ["BEN", "Fa0", "10.92.0.12/24", ""],
      ["CARA", "Fa0", "10.92.0.13/24", ""],
      ["SRV", "Gi0", "10.92.0.10/24", "prices.txt, user `staff`, password `srv92`"],
    ],
  },
  tasks: [
    {title: "Address the devices", text: "Set the addresses from the plan. All four devices use one subnet and need no gateway. Ping each from CARA."},
    {title: "Make ANA a peer", text: "On ANA open Services and start the FTP service with the user `share` and publish the file `sketch.txt` with the text `Logo draft`. ANA is both a user's PC and a file source."},
    {title: "Make SRV the server", text: "On SRV open Services and start the FTP service with the user `staff` and publish `prices.txt` with the text `Rate card`."},
    {title: "Fetch from both", text: "From CARA download `sketch.txt` from ANA, then `prices.txt` from SRV. Do the same from BEN."},
    {title: "Compare what each design depends on", text: "The peer file exists only while ANA is on and sharing. The server file is available whenever SRV is up, and one place holds the price list for everyone. Write one sentence on what each design costs: a peer needs nothing extra but each PC must be on, a server needs a machine that is always on and someone to look after it."},
  ],
  answer: {
    ANA: `
      interface fa0
       ip address 10.92.0.11 255.255.255.0
      exit
      service ftp
      ftp user share peer92
      ftp file sketch.txt ${encode("Logo draft")}`,
    BEN: `
      interface fa0
       ip address 10.92.0.12 255.255.255.0`,
    CARA: `
      interface fa0
       ip address 10.92.0.13 255.255.255.0`,
    SRV: `
      interface gi0
       ip address 10.92.0.10 255.255.255.0
      service ftp
      ftp user staff srv92
      ftp file prices.txt ${encode("Rate card")}`,
  },
  practice: [
    {type: "ping", task: 1, text: "CARA can reach ANA", from: "CARA", to: "10.92.0.11", hint: "Check the addresses."},
    {type: "ping", task: 1, text: "CARA can reach the server", from: "CARA", to: "10.92.0.10", hint: "Check the server's address."},
    {type: "connect", task: 4, text: "ANA's PC serves files", from: "CARA", to: "10.92.0.11", port: 21, hint: "A PC can run a file service too."},
    {type: "connect", task: 4, text: "The server serves files", from: "BEN", to: "10.92.0.10", port: 21, hint: "Turn the file service on."},
    {type: "ping", task: 4, text: "BEN can reach ANA", from: "BEN", to: "10.92.0.11", hint: "Check BEN's address."},
    {type: "config", task: 2, text: "ANA has the FTP user share", device: "ANA", line: "ftp user share peer92", exact: true, hint: "Add the account."},
    {type: "file", task: 2, text: "ANA publishes sketch.txt", device: "ANA", name: "sketch.txt", hint: "Publish the file on ANA."},
    {type: "config", task: 3, text: "SRV has the FTP user staff", device: "SRV", line: "ftp user staff srv92", exact: true, hint: "Add the account."},
    {type: "file", task: 3, text: "SRV publishes prices.txt", device: "SRV", name: "prices.txt", hint: "Publish the file on SRV."},
  ],
  checks: [
    ping("CARA", "10.92.0.11", "CARA reaches ANA."),
    ping("CARA", "10.92.0.10", "CARA reaches the server."),
    {device: "CARA", command: "ftp 10.92.0.11 passive share peer92 get sketch.txt", expect: "Logo draft", says: "CARA downloads the sketch from ANA's PC: a peer is serving it."},
    {device: "CARA", command: "ftp 10.92.0.10 passive staff srv92 get prices.txt", expect: "Rate card", says: "CARA downloads the price list from the server."},
    {device: "BEN", command: "ftp 10.92.0.11 passive share peer92 get sketch.txt", expect: "Logo draft", says: "BEN gets the same sketch from ANA."},
    {device: "BEN", command: "ftp 10.92.0.10 passive staff srv92 get prices.txt", expect: "Rate card", says: "BEN gets the same price list from the server."},
    {device: "BEN", command: "ftp 10.92.0.11 passive share peer92 get prices.txt", expect: "550 File unavailable", says: "ANA does not hold the price list. Each source serves only its own files."},
  ],
  troubleshooting: [
    "If a connection is refused, check that FTP is on. If sign-in fails, check the user and password in the plan. ANA and SRV use different accounts.",
    "If a file is unavailable, check the file names with `show running-config` on both ANA and SRV.",
  ],
  further: ["On ANA run `no service ftp` and fetch the sketch again. Expect `% refused` because ANA has stopped accepting FTP connections. Then explain what a copy on SRV would change."],
};
