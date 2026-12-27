import {noPing} from "./lib.mjs";

const PSK = "bright-porch-24", SIGN_IN = "workshop Lamp-Light-24";

export default {
  named: ["R1", "SW1"],
  id: "net-24-iot",
  course: "NET",
  topic: "IoT and industrial devices",
  covers: ["connectivity-devices", "wireless-security-setup", "access-security"],
  title: "Build a small IoT network with a rule",
  about: "Put a motion sensor and a Wi-Fi lamp on their own VLAN and wireless network, and have the lamp light when something moves.",
  minutes: 45,
  goal: "Join small devices to a network of their own, run an MQTT broker for them, and write a rule that switches the lamp from the motion sensor.",
  scenario: "A workshop wants its entrance lamp to light when someone walks in. The motion sensor, Motion1, is wired to the switch SW1. The lamp, Lamp1, joins by Wi-Fi through the access point AP1. The server SRV1 is to pass their messages. These devices are to have their own VLAN and wireless network, and are not to open connections to the office.",
  roles: {R1: "Router between the two VLANs", SW1: "Workshop switch", SRV1: "MQTT broker", AP1: "Access point for the devices", Motion1: "Motion sensor", Lamp1: "Wi-Fi lamp", PC1: "Office PC"},
  nodes: [
    {name: "R1", kind: "router", model: "R2"},
    {name: "SW1", kind: "switch", model: "S8"},
    {name: "SRV1", kind: "server", model: "SERVER"},
    {name: "AP1", kind: "host", model: "AP"},
    {name: "Motion1", kind: "host", model: "IOT-MOTION"},
    {name: "Lamp1", kind: "host", model: "IOT-LAMP"},
    {name: "PC1", kind: "host", model: "PC"},
  ],
  links: [
    ["R1:GigabitEthernet0/0", "SW1:GigabitEthernet0/1"],
    ["SRV1:GigabitEthernet0", "SW1:FastEthernet0/1"],
    ["Motion1:FastEthernet0", "SW1:FastEthernet0/2"],
    ["AP1:Ethernet0", "SW1:FastEthernet0/3"],
    ["PC1:FastEthernet0", "SW1:FastEthernet0/4"],
  ],
  layout: {R1: {x: 100, y: 180}, SW1: {x: 310, y: 180}, SRV1: {x: 310, y: 40}, Motion1: {x: 310, y: 330}, AP1: {x: 520, y: 180}, Lamp1: {x: 620, y: 290}, PC1: {x: 100, y: 330}},
  plan: {
    columns: ["VLAN", "Use", "SW1 ports", "Gateway on R1", "Addresses"],
    rows: [
      ["10", "OFFICE", "Fa0/4", "Gi0/0.10, 10.24.10.1/24", "PC1 10.24.10.21"],
      ["30", "IOT", "Fa0/1, Fa0/2, Fa0/3", "Gi0/0.30, 10.24.30.1/24", "SRV1 10.24.30.10, devices by DHCP"],
    ],
  },
  tasks: [
    {title: "Give the devices their own VLAN", text: "On SW1 create VLAN 10 (OFFICE) and VLAN 30 (IOT), put the ports in them as in the plan and make Gi0/1 a trunk. On R1 bring up Gi0/0 and create the two subinterfaces. Create a DHCP pool named IOT for 10.24.30.0/24, excluding 10.24.30.1 through 10.24.30.20."},
    {title: "Set up the wireless network", text: `On AP1 set the SSID to Workshop-IoT with WPA2 and the passphrase ${PSK}. On Lamp1 join that network and get an address by DHCP.`, hint: "The lamp's wireless commands start with `wifi`; its interface is Wlan0."},
    {title: "Address the rest", text: "Give SRV1 the address 10.24.30.10/24. Give PC1 the address 10.24.10.21/24 and the gateway 10.24.10.1. Motion1 takes its address by DHCP."},
    {title: "Run the broker", text: `On SRV1 turn on the MQTT broker and add the user ${SIGN_IN.split(" ")[0]} with the password ${SIGN_IN.split(" ")[1]}. Point Motion1 and Lamp1 at the broker and have both sign in.`, hint: "On the devices the commands start with `iot`. `show mqtt` on SRV1 lists who is connected."},
    {title: "Write the rule", text: "On SRV1 add a rule: when home/motion1/state is on, send on to home/lamp1/set. Add a second rule that sends off when it is off. Then make something move at Motion1 and watch the lamp.", hint: "`sense motion` on Motion1, or its Device tab."},
    {title: "Keep the devices out of the office", text: "On R1 stop VLAN 30 from reaching 10.24.10.0/24 with an access list on Gi0/0.30, and let everything else through."},
  ],
  answer: {
    SW1: `
      vlan 10
       name OFFICE
      vlan 30
       name IOT
      interface gi0/1
       switchport mode trunk
      interface fa0/1
       switchport mode access
       switchport access vlan 30
      interface fa0/2
       switchport mode access
       switchport access vlan 30
      interface fa0/3
       switchport mode access
       switchport access vlan 30
      interface fa0/4
       switchport mode access
       switchport access vlan 10`,
    R1: `
      interface gi0/0
       no shutdown
      interface gi0/0.10
       encapsulation dot1q 10
       ip address 10.24.10.1 255.255.255.0
      interface gi0/0.30
       encapsulation dot1q 30
       ip address 10.24.30.1 255.255.255.0
      exit
      ip dhcp excluded-address 10.24.30.1 10.24.30.20
      ip dhcp pool IOT
       network 10.24.30.0 255.255.255.0
       default-router 10.24.30.1
      ip access-list IOT-IN
       deny ip 10.24.30.0/24 10.24.10.0/24
       permit ip any any
      interface gi0/0.30
       ip access-group IOT-IN in`,
    AP1: `
      wlan ssid Workshop-IoT
      wlan security wpa2-psk ${PSK}`,
    SRV1: `
      interface gi0
       ip address 10.24.30.10 255.255.255.0
      exit
      mqtt broker
      mqtt user ${SIGN_IN}
      mqtt rule home/motion1/state = on send on home/lamp1/set
      mqtt rule home/motion1/state = off send off home/lamp1/set`,
    PC1: `
      interface fa0
       ip address 10.24.10.21 255.255.255.0
      exit
      ip default-gateway 10.24.10.1`,
    Motion1: `
      interface fa0
       ip address dhcp
      exit
      iot login ${SIGN_IN}
      iot broker 10.24.30.10`,
    Lamp1: `
      wifi ssid Workshop-IoT psk ${PSK}
      interface Wlan0
       ip address dhcp
      exit
      iot login ${SIGN_IN}
      iot broker 10.24.30.10`,
  },
  practice: [
    {type: "vlan", task: 1, text: "SW1 has VLAN 30 named IOT", device: "SW1", vlan: 30, name: "IOT", hint: "Create the VLAN and name it."},
    {type: "vlan", task: 1, text: "SW1 has VLAN 10 named OFFICE", device: "SW1", vlan: 10, name: "OFFICE", hint: "Create the VLAN and name it."},
    ...[1, 2, 3, 4].map(port => ({type: "config", task: 1, text: `SW1 Fa0/${port} is an access port`, device: "SW1", under: `interface fa0/${port}`, line: "switchport mode access", hint: "Set the port mode."})),
    {type: "config", task: 1, text: "The first twenty device addresses are not handed out", device: "R1", line: "ip dhcp excluded-address 10.24.30.1 10.24.30.20", hint: "Exclude them before the pool gives them away."},
    {type: "config", task: 2, text: "AP1 offers the network Workshop-IoT", device: "AP1", line: "wlan ssid Workshop-IoT", hint: "Set the network name."},
    {type: "config", task: 2, text: "The network requires a passphrase", device: "AP1", line: "wlan security wpa2-psk", hint: "Choose WPA2."},
    {type: "address", task: 2, text: "Lamp1 has an address from DHCP", device: "Lamp1", dhcp: true, hint: "Check the network name, the passphrase, the port's VLAN and the pool."},
    {type: "address", task: 3, text: "Motion1 has an address from DHCP", device: "Motion1", dhcp: true, hint: "Check VLAN 30 and the pool."},
    {type: "connect", task: 4, text: "The broker accepts connections from the devices", from: "Motion1", to: "10.24.30.10", port: 1883, hint: "Turn on the broker on SRV1 and check its address."},
    {type: "topic", task: 4, text: "Motion1 reports movement to the broker", device: "SRV1", topic: "home/motion1/state", value: "on", trigger: "Motion1", event: "motion", hint: "Motion1 needs the broker's address, and the user name and password."},
    {type: "config", task: 4, text: "The broker asks devices to sign in", device: "SRV1", line: "mqtt user workshop", hint: "Add the user on SRV1."},
    {type: "device", task: 5, text: "Movement lights the lamp", device: "Lamp1", state: "on", trigger: "Motion1", event: "motion", hint: "Check the rule's topics, and that Lamp1 is connected to the broker."},
    {type: "config", task: 5, text: "A second rule switches the lamp off", device: "SRV1", line: "mqtt rule home/motion1/state = off send off home/lamp1/set", hint: "Write the rule for the message off."},
    {type: "ping", task: 6, text: "The devices cannot reach the office", from: "Lamp1", to: "10.24.10.21", reach: false, hint: "Apply the access list on Gi0/0.30, inbound."},
    ...["Motion1", "Lamp1"].map(from => ({type: "connect", task: 6, text: `${from} cannot open a connection into the office`, from, to: "10.24.10.21", port: 80, reach: false, refusal: true, hint: "Deny all IP traffic from the devices' subnet to the office, not one kind or one device."})),
    {type: "ping", task: 6, text: "The devices still reach their gateway", from: "Lamp1", to: "10.24.30.1", hint: "The access list must let other traffic through."},
  ],
  checks: [
    {device: "Lamp1", command: "show wifi", wait: 20, expect: [/Workshop-IoT/, /associated/], says: "The lamp is on the devices' wireless network."},
    {device: "SRV1", command: "show mqtt", wait: 20, expect: [/Motion1/, /Lamp1/], says: "Both devices are connected to the broker."},
    {device: "Motion1", command: "sense motion", expect: /Movement/i, says: "The sensor notices movement."},
    {device: "Lamp1", command: "show device", expect: /\bon\b/, says: "The rule has switched the lamp on."},
    {device: "Lamp1", command: "show device", wait: 20, expect: /\boff\b/, says: "The movement is over, and the second rule has switched the lamp off."},
    noPing("Lamp1", "10.24.10.21", "The lamp cannot reach the office PC."),
  ],
  troubleshooting: [
    "`show wifi` on Lamp1 says whether it found the network and whether the passphrase matched.",
    "A device that says it is not authorized has no user name, or one that differs from the broker's.",
    "A lamp that stays off: compare the rule's topics with what `show mqtt` on SRV1 lists. Capital letters matter.",
    "No address on a device: check its switch port is in VLAN 30 and that the pool matches Gi0/0.30.",
  ],
  further: [
    "Pull the cable from Motion1 and wait a minute. What does the broker hold on home/motion1/status, and who wrote it?",
    "In Simulation mode, enter `no iot broker` and then `iot broker 10.24.30.10` on Motion1 so that it signs in again, show only TCP, and use Inspect frame on the rows from Motion1 that carry data (76 B) until the layer 7 details begin `MQTT CONNECT`. What do they say about the password? Who should share this network?",
  ],
};
