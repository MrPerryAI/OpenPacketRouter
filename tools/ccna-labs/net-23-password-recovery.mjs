import {ping} from "./lib.mjs";
import {credentialDigest, obscurePassword} from "../../engine/src/management.js";

// The passwords "nobody knows". The checks only look for them to be gone.
const OLD_SECRET = "Harbor-Slate-58", OLD_CONSOLE = "Quill-Ember-31";

export default {
  id: "net-23-password-recovery",
  course: "NET",
  topic: "Password recovery",
  covers: ["wan-faults", "troubleshooting-methodology"],
  title: "Recover a router whose passwords are lost",
  about: "Get back into a working router without its passwords, keep its configuration, and set new ones.",
  minutes: 25,
  goal: "Set new passwords on R1 without losing its configuration.",
  scenario: "The person who set up R1 has left, and nobody wrote down its passwords. R1 still routes between the office PC and the file server, so its configuration must be kept. You have the router in front of you: you can use its console and its power switch.",
  roles: {R1: "Router with lost passwords", PC: "Office PC", SRV: "File server"},
  nodes: [
    {name: "R1", kind: "router", model: "R2"},
    {name: "PC", kind: "host", model: "PC"},
    {name: "SRV", kind: "server", model: "SERVER"},
  ],
  links: [
    ["PC:FastEthernet0", "R1:GigabitEthernet0/0"],
    ["SRV:GigabitEthernet0", "R1:GigabitEthernet0/1"],
  ],
  plan: {
    columns: ["Device", "Interface", "IPv4 address", "Gateway"],
    rows: [["R1", "Gi0/0", "10.23.1.1/24", ""], ["R1", "Gi0/1", "10.23.2.1/24", ""], ["PC", "Fa0", "10.23.1.10/24", "10.23.1.1"], ["SRV", "Gi0", "10.23.2.10/24", "10.23.2.1"]],
  },
  start: {
    R1: `
      hostname R1
      interface g0/0
       ip address 10.23.1.1 255.255.255.0
       no shutdown
      interface g0/1
       ip address 10.23.2.1 255.255.255.0
       no shutdown
       exit
      enable secret ${OLD_SECRET}
      line console 0
       password ${OLD_CONSOLE}
       login
       exit`,
    PC: `
      interface fa0
       ip address 10.23.1.10 255.255.255.0
       exit
      ip default-gateway 10.23.1.1`,
    SRV: `
      interface g0
       ip address 10.23.2.10 255.255.255.0
       exit
      ip default-gateway 10.23.2.1`,
  },
  faults: ["R1's console asks for a password that nobody knows", "R1's enable secret is one that nobody knows"],
  tasks: [
    {title: "See the problem", text: "Open the console of R1. It asks for a password that you do not have. From PC, ping 10.23.2.10: the router is still doing its job, so erasing it is not an answer."},
    {title: "Interrupt the start", text: "At the R1 console type `power off`, then `power on` (at a `Password:` prompt your typing is hidden; the power button on the Physical tab does the same). While R1 is starting, type `break` before anything else. The prompt changes to `rommon 1 >`, the boot monitor.", hint: "If the console says the session is closed, press Enter first. If R1 asks for a password again, the start was not interrupted: turn it off and on once more."},
    {title: "Start without the saved configuration", text: "Type `confreg 0x2142`, then `reset`. R1 starts as if it were new and asks whether to run the guided first-time setup: answer `no`.", hint: "0x2142 tells the router to skip its saved configuration. The configuration is not erased."},
    {title: "Bring the configuration back", text: "Type `enable` (no password is needed now), then `copy startup-config running-config`. The name R1 returns in the prompt, and `show ip interface brief` shows the addresses again.", hint: "Copy in this direction. Saving now would replace the saved configuration with an empty one."},
    {title: "Set new passwords", text: "In configuration mode set a new `enable secret`, and on `line console 0` a new `password` with `login`. Choose your own and remember them."},
    {title: "Put the register back and save", text: "In configuration mode type `config-register 0x2102`. Return to privileged mode, check `show version`, and type `write memory`.", hint: "Without 0x2102, R1 would skip its saved configuration every time it starts."},
  ],
  // What the guide has the student type before there is a configuration to change: the console's own steps.
  recover: {R1: ["power off", "power on", "break", "confreg 0x2142", "reset", "no", "enable", "copy startup-config running-config"]},
  answer: {
    R1: `
      enable secret New-Secret-23
      line console 0
       password New-Console-23
       login
       exit
      config-register 0x2102
      do write memory`,
  },
  practice: [
    {type: "config", task: 4, text: "R1 has its name again", device: "R1", line: "hostname R1", hint: "Copy the saved configuration back."},
    {type: "address", task: 4, text: "R1 Gi0/0 has its address", device: "R1", port: "g0/0", address: "10.23.1.1/24", hint: "Copy the saved configuration back; do not type it again from memory."},
    {type: "ping", task: 4, text: "PC reaches the file server", from: "PC", to: "10.23.2.10", hint: "R1 needs both of its addresses, and its ports up."},
    {type: "config", task: 5, text: "R1 has an enable secret", device: "R1", line: "enable secret", hint: "Set one in configuration mode."},
    {type: "config", task: 5, text: "The lost enable secret is gone", device: "R1", line: `enable secret digest ${credentialDigest(OLD_SECRET)}`, absent: true, hint: "Set a new enable secret."},
    {type: "config", task: 5, text: "The console has a password", device: "R1", under: "line console 0", line: "password", hint: "Set one on line console 0."},
    {type: "config", task: 5, text: "The console asks for that password", device: "R1", under: "line console 0", line: "login", exact: true, hint: "A line password is only asked for with login."},
    {type: "config", task: 5, text: "No server or list decides who may use the console", device: "R1", line: "aaa new-model", absent: true, hint: "This lab uses the line password: remove aaa new-model."},
    {type: "config", task: 5, text: "The lost console password is gone", device: "R1", under: "line console 0", line: `password ${OLD_CONSOLE}`, absent: true, hint: "Set a new password on line console 0."},
    {type: "config", task: 5, text: "The lost console password was not only hidden", device: "R1", under: "line console 0", line: `password 7 ${obscurePassword(OLD_CONSOLE)}`, absent: true, hint: "Set a new password on line console 0."},
    {type: "register", task: 6, text: "R1 will use its saved configuration when it starts", device: "R1", hint: "Look at the last line of show version."},
    {type: "saved", task: 6, text: "The new configuration is saved", device: "R1", hint: "Use write memory."},
  ],
  checks: [
    {device: "R1", command: "show ip interface brief", expect: [/Gi0\/0\s+10\.23\.1\.1\/24\s+manual\s+up\s+up/, /Gi0\/1\s+10\.23\.2\.1\/24\s+manual\s+up\s+up/], says: "Both of R1's addresses are back and its ports are up."},
    ping("R1", "10.23.2.10", "R1 reaches the file server."),
    {device: "R1", command: "show version", expect: /0x2102/, says: "The last line shows that 0x2102 is used from the next start (or is in use, after a reload).", sample: false},
    {device: "R1", command: "show startup-config", expect: [/^hostname R1$/m, /^enable secret digest /m], reject: [credentialDigest(OLD_SECRET), OLD_CONSOLE], says: "The saved configuration has R1's settings and only your new passwords.", sample: false},
  ],
  troubleshooting: [
    "If `break` is refused or R1 asks for a password again, something was typed before `break`. Turn R1 off and on and type `break` first.",
    "If R1 has no addresses after `enable`, run `copy startup-config running-config`.",
    "If R1 starts empty after a later reload, the register is still 0x2142: copy the configuration back, set `config-register 0x2102` and save.",
    "A switch is recovered the same way with other commands: in its boot monitor, `flash_init`, `rename flash:config.text flash:config.old`, `boot`, and later `rename flash:config.old flash:config.text`.",
  ],
  further: ["Run `reload` and sign in with your new passwords.", "While the console is locked, the map and the Config tab still show R1's addresses, and a downloaded network file holds the console password as readable text. Say what a real router would protect differently.", "Say why anyone who can reach a router's console and power switch can take it over, and what that means for where routers are kept."],
};
