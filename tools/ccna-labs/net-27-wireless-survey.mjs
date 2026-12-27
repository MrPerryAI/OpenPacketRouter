export default {
  id: "net-27-wireless-survey",
  course: "NET",
  topic: "Wireless networks",
  covers: ["wireless-characteristics"],
  title: "Survey a floor and fix a slow wireless client",
  about: "Read signal strength and speed on a floor with two access points, then choose channels and standards.",
  minutes: 30,
  goal: "Stop the two access points sharing one channel and make the slow laptop fast. Signal strength, speeds and walls are a simplified model of a real floor.",
  scenario: "An office floor has two access points joined by a switch, with a file server on the same switch. A meeting room in the east half has solid walls. People at the west end say the wireless is slow, although their laptops are new. Whoever installed the access points left both on channel 6.",
  roles: {"AP-WEST": "Older access point at the west end", "AP-EAST": "Access point at the east end", SW: "Switch", SRV: "File server", "LT-WEST": "New laptop, west desks", "LT-ROOM": "Laptop in the meeting room"},
  nodes: [
    {name: "SW", kind: "switch", model: "S24"},
    {name: "SRV", kind: "server", model: "SERVER"},
    {name: "AP-WEST", kind: "host", model: "AP", pos: [40, 30], wlan: {ssid: "Floor", channel: 6, security: "open", standard: "802.11g"}},
    {name: "AP-EAST", kind: "host", model: "AP", pos: [110, 30], wlan: {ssid: "Floor", channel: 6, security: "open", standard: "802.11n"}},
    {name: "LT-WEST", kind: "host", model: "WLAPTOP", pos: [28, 42], wifi: {ssid: "Floor", standard: "802.11ax"}, ifaces: {Wlan0: "10.25.0.11/24"}},
    {name: "LT-ROOM", kind: "host", model: "WLAPTOP", pos: [128, 52], wifi: {ssid: "Floor", standard: "802.11ax"}, ifaces: {Wlan0: "10.25.0.12/24"}},
  ],
  links: [
    ["SRV:GigabitEthernet0", "SW:FastEthernet0/3"],
    ["AP-WEST:Ethernet0", "SW:FastEthernet0/1"],
    ["AP-EAST:Ethernet0", "SW:FastEthernet0/2"],
  ],
  walls: [{x: 122, y: 44, w: 28, h: 22, loss: 8}],
  layout: {SW: {x: 300, y: 20}, SRV: {x: 420, y: 20}, "AP-WEST": {x: 160, y: 120}, "AP-EAST": {x: 440, y: 120}, "LT-WEST": {x: 112, y: 168}, "LT-ROOM": {x: 512, y: 208}},
  plan: {
    columns: ["Device", "IPv4 address", "Note"],
    rows: [["SRV", "10.25.0.10/24", ""], ["LT-WEST", "10.25.0.11/24", "802.11ax adapter"], ["LT-ROOM", "10.25.0.12/24", "802.11ax adapter"],
      ["AP-WEST", "", "can run 802.11a, b, g, n, ac or ax"], ["AP-EAST", "", "can run 802.11a, b, g, n, ac or ax"]],
  },
  start: {
    SW: "hostname SW",
    SRV: `
      interface g0
       ip address 10.25.0.10 255.255.255.0
       exit`,
  },
  faults: ["Both access points use channel 6, so they take turns on the same air", "AP-WEST runs 802.11g, which holds back the new laptop beside it", "AP-EAST runs 802.11n, too slow for the laptop behind the meeting room wall"],
  tasks: [
    {title: "Survey the floor", text: "On AP-WEST and then AP-EAST run `show wlan clients`. Write down each laptop's signal in dBm, the standard used and the speed. In Studio, select an access point to see its range, and point at a wireless link to read the same figures.", hint: "A signal nearer to 0 is stronger: -50 dBm is stronger than -70 dBm."},
    {title: "Time a transfer", text: "Wait half a minute for the switch ports to start. From LT-WEST run `speedtest 10.25.0.10`, then the same from LT-ROOM."},
    {title: "Explain what you see", text: "Run `show wlan` on each access point. Which channel is it on, and who shares its air? Why is LT-WEST slow when its adapter is new?", hint: "A link uses the newest standard that both ends speak."},
    {title: "Pick channels", text: "Give the two access points channels that do not overlap. At 2.4 GHz only 1, 6 and 11 are clear of each other; the 5 GHz channels 36 and up are separate from all of them.", hint: "wlan channel 11 stays at 2.4 GHz. For wlan channel 36, give the access point wlan standard 802.11ax first: 802.11g has no 5 GHz."},
    {title: "Pick standards", text: "Move AP-WEST to a newer standard and test the laptop again. A higher frequency and a wider channel carry more, but reach less far.", hint: "wlan standard 802.11ax. wlan width 40 or 80 on a 5 GHz channel."},
    {title: "Check the meeting room", text: "LT-ROOM needs 30 Mb/s through the wall. Try a newer standard on AP-EAST, at 2.4 GHz and at 5 GHz, and keep the better choice."},
  ],
  answer: {
    "AP-WEST": `
      wlan standard 802.11ax
      wlan channel 36`,
    "AP-EAST": `
      wlan standard 802.11ax`,
  },
  practice: [
    {type: "wifi", task: 4, text: "AP-WEST has its channel to itself", device: "AP-WEST", alone: true, hint: "Pick a channel that does not overlap AP-EAST's."},
    {type: "wifi", task: 4, text: "AP-EAST has its channel to itself", device: "AP-EAST", alone: true, hint: "Pick a channel that does not overlap AP-WEST's."},
    {type: "wifi", task: 5, text: "LT-WEST is connected at 80 Mb/s or more", device: "LT-WEST", rate: 80, hint: "Move AP-WEST to a newer standard."},
    {type: "speed", task: 5, text: "LT-WEST downloads from the server at 70 Mb/s or more", from: "LT-WEST", to: "10.25.0.10", down: 70, hint: "Check AP-WEST's standard."},
    {type: "wifi", task: 6, text: "LT-ROOM still has a usable connection through the wall", device: "LT-ROOM", rate: 30, hint: "A newer standard helps, and 2.4 GHz reaches farther than 5 GHz."},
  ],
  checks: [
    {device: "AP-WEST", command: "show wlan", expect: /802\.11ax/, says: "AP-WEST runs a newer standard on a channel of its own."},
    {device: "AP-WEST", command: "show wlan clients", expect: /LT-WEST.*802\.11ax/, says: "LT-WEST's signal and speed."},
    {device: "AP-EAST", command: "show wlan clients", expect: /LT-ROOM.*802\.11ax/, says: "LT-ROOM's signal and speed through the wall."},
    {device: "LT-WEST", command: "speedtest 10.25.0.10", expect: /Download:.*Mb\/s/, says: "A download many times faster than before."},
  ],
  troubleshooting: [
    "If a laptop is not connected, check that the access point's network name is Floor and that the laptop is in range.",
    "If the speed did not change, run `show wlan clients` and see which standard the link really uses.",
    "If two access points still share air, their channels overlap: at 2.4 GHz they must be at least five numbers apart.",
  ],
  further: ["Move LT-WEST farther from AP-WEST and watch the speed fall with the signal.", "Draw a second wall between AP-WEST and its laptop and compare 2.4 GHz with 5 GHz."],
};
