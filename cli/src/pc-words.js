// The words a PC's or server's prompt takes, shared by the CLI and by Studio's Command Prompt so that the two cannot differ.
// cli/test/pc-words.test.js fails when a command for a computer starts with a word that is not listed here.

/** First word of every command a computer's prompt runs (a phone's and a smart device's too: the CLI says which device has them). */
export const PC_WORDS = new Set(["answer", "arp", "browse", "call", "decline", "del", "dir", "echo", "enable", "exit", "firewall", "ftp", "hangup",
  "iot", "ipconfig", "ipv6config", "lock", "mail", "modbus", "more", "mosquitto_pub", "multicast", "mosquitto_sub", "netstat", "no", "nslookup", "ntp", "ping",
  "portscan", "power", "proxy", "ren", "sense", "show", "snmpget", "snmpgetnext", "snmpwalk", "speedtest", "ssh", "telnet", "terminal", "traceroute",
  "tracert", "traffic", "turn", "type", "unlock", "wait", "write", "balancer", "webfilter"]);

export const PC_HELP = "Commands: ipconfig [/all|/renew|/release], ipv6config, netstat [-a], ping <name or ip>, tracert <name or ip>, nslookup [name], " +
  "arp -a, portscan <name or ip> [ports], telnet <ip>, ssh <user>@<ip>, ftp <host>, browse <page>, proxy [address], firewall, " +
  "snmpget, snmpgetnext, snmpwalk, dir, type <file>, echo <text> > <file>, ren <old> <new>, del <file>, mosquitto_pub, mosquitto_sub, modbus, multicast. " +
  "Type a command and ? in the CLI tab to see what may follow it.";

/** The spellings a computer accepts that the command tables do not hold: `ssh user@address`, and `arp` alone. */
export function pcLine(text) {
  const login = /^ssh\s+([^@\s]+)@([^@\s]+)$/i.exec(text.trim());
  if (login) return `ssh -l ${login[1]} ${login[2]}`;
  return /^arp(\s+[-/][ag])?$/i.test(text.trim()) ? "arp -a" : text;   // `arp -g` and `arp /a` show the table on Windows too
}
