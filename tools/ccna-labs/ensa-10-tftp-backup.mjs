import {ping} from "./lib.mjs";

export default {
  id: "ensa-10-tftp-backup",
  course: "ENSA",
  topic: "Network management",
  covers: ["diagrams-baselines", "tcpip-suite"],
  title: "Back up a router and load an image with TFTP",
  about: "Copy a router's configuration to a TFTP server, bring it back, and copy an image from the server into flash.",
  minutes: 30,
  goal: "Save the running configuration to a TFTP server, restore it from there, and copy a software image into the router's flash.",
  scenario: "Before an upgrade the team keeps a copy of the router's configuration on a file server and loads the new image from the same server.",
  roles: {SITE: "Site router", BACKUP: "TFTP file server"},
  nodes: [
    {name: "SITE", kind: "router", model: "R2"},
    {name: "BACKUP", kind: "server", model: "SERVER"},
  ],
  links: [["SITE:GigabitEthernet0/0", "BACKUP:GigabitEthernet0"]],
  plan: {
    columns: ["Device", "Interface", "Address", "Default gateway"],
    rows: [
      ["SITE", "Gi0/0", "10.18.1.1/24", ""],
      ["BACKUP", "Gi0", "10.18.1.10/24", "10.18.1.1"],
    ],
  },
  tasks: [
    {title: "Address the link", text: "Set the addresses in the plan and bring SITE Gi0/0 up. Check that SITE can ping BACKUP."},
    {title: "Start the TFTP service", text: "On BACKUP, run `service tftp`. Add a practice image of 2048 bytes called `c2900-update.bin` with `tftp file c2900-update.bin %7B%22size%22%3A2048%7D`. In Studio you can add the same file from the TFTP panel under Services."},
    {title: "Back up the configuration", text: "On SITE, copy the running configuration to the server as `site-confg`: `copy running-config tftp://10.18.1.10/site-confg`. The file now appears on BACKUP."},
    {title: "Copy the image to flash", text: "On SITE, run `copy tftp://10.18.1.10/c2900-update.bin flash:` and then `show flash:` to see the new file next to the one that was already there."},
    {title: "Restore the configuration", text: "Add a description of your choice to Gi0/0 on SITE, then run `copy tftp://10.18.1.10/site-confg running-config`. The commands from the file are merged into the running configuration: settings in the file come back, but settings the file does not mention stay as they are."},
  ],
  answer: {
    BACKUP: `
      interface GigabitEthernet0
       ip address 10.18.1.10 255.255.255.0
      ip default-gateway 10.18.1.1
      service tftp
      tftp file c2900-update.bin %7B%22size%22%3A2048%7D`,
    SITE: `
      interface g0/0
       ip address 10.18.1.1 255.255.255.0
       no shutdown
       exit
      do copy running-config tftp://10.18.1.10/site-confg
      do copy tftp://10.18.1.10/c2900-update.bin flash:
      interface g0/0
       description lab change
      do copy tftp://10.18.1.10/site-confg running-config`,
  },
  practice: [
    {type: "config", task: 2, text: "BACKUP has TFTP turned on", device: "BACKUP", line: "service tftp", hint: "Open Services and check TFTP."},
    {type: "ping", task: 1, text: "SITE can reach the TFTP server", from: "SITE", to: "10.18.1.10", hint: "Check the addresses and that the router port is on."},
    {type: "file", task: 3, text: "The server holds a backup of SITE's configuration", device: "BACKUP", name: "site-confg", hint: "Copy the running configuration to the server."},
    {type: "file", task: 4, text: "The new image is in SITE's flash", device: "SITE", name: "c2900-update.bin", hint: "Copy it from the server."},
    {type: "file", task: 2, text: "BACKUP has the practice image", device: "BACKUP", name: "c2900-update.bin", hint: "Start TFTP and add the file."},
    {type: "config", task: 5, text: "SITE Gi0/0 kept the description you added", device: "SITE", under: "interface g0/0", line: "description", hint: "Merging the saved file leaves settings it does not mention."},
    {type: "config", task: 1, text: "BACKUP has its default gateway", device: "BACKUP", line: "ip default-gateway 10.18.1.1", hint: "Use the router address."},
  ],
  checks: [
    ping("SITE", "10.18.1.10", "SITE can reach the TFTP server."),
    {device: "SITE", command: "show flash:", expect: /c2900-update\.bin/, says: "The image is in SITE's flash."},
  ],
  troubleshooting: [
    "If a copy times out, check that BACKUP runs the TFTP service and that SITE can ping 10.18.1.10.",
    "If the server says the file was not found, check the file name: names are case-sensitive.",
  ],
  further: ["Save with `write memory`. Copy the saved startup configuration instead (`copy startup-config tftp://10.18.1.10/startup-confg`) and compare the two files in the TFTP panel."],
};
