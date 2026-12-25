// The words a PC's or server's prompt takes, shared by the CLI and by Studio's Command Prompt so that the two cannot differ.
// cli/test/pc-words.test.js fails when a command for a computer starts with a word that is not listed here.

/** First word of every command a computer's prompt runs (a phone's and a smart device's too: the CLI says which device has them). */
export const PC_WORDS = new Set(["answer", "arp", "browse", "call", "decline", "del", "dir", "echo", "enable", "exit", "firewall", "ftp", "hangup",
  "iot", "ipconfig", "ipv6config", "lock", "mail", "modbus", "more", "mosquitto_pub", "mosquitto_sub", "netstat", "no", "nslookup", "ntp", "ping",
  "portscan", "power", "proxy", "ren", "sense", "show", "snmpget", "snmpgetnext", "snmpwalk", "speedtest", "ssh", "telnet", "terminal", "traceroute",
  "tracert", "traffic", "turn", "type", "unlock", "wait", "write", "balancer", "webfilter"]);

export const PC_HELP = "Commands: ipconfig [/all|/renew|/release], ipv6config, netstat [-a], ping <name or ip>, tracert <name or ip>, nslookup [name], " +
  "arp -a, portscan <name or ip> [ports], telnet <ip>, ssh <user>@<ip>, ftp <host>, browse <page>, proxy [address], firewall, " +
  "snmpget, snmpgetnext, snmpwalk, dir, type <file>, echo <text> > <file>, ren <old> <new>, del <file>, mosquitto_pub, mosquitto_sub, modbus. " +
  "Type a command and ? in the CLI tab to see what may follow it.";

/** The spellings a computer accepts that the command tables do not hold: `ssh user@address`, and `arp` alone. */
export function pcLine(text) {
  const login = /^ssh\s+([^@\s]+)@([^@\s]+)$/i.exec(text.trim());
  if (login) return `ssh -l ${login[1]} ${login[2]}`;
  return /^arp(\s+[-/][ag])?$/i.test(text.trim()) ? "arp -a" : text;   // `arp -g` and `arp /a` show the table on Windows too
}

/** The words a line runs: without `do`, a `> file` or a `| filter` behind it. */
function commandWords(line) {
  const words = String(line).split(/[>|]/)[0].trim().split(/\s+/);
  if (words[0]?.toLowerCase() === "do") words.shift();
  return words;
}
const shortFor = (word, command) => word?.length >= 2 && command.startsWith(word.toLowerCase());
const startsOneOf = (word, choices) => !!word && choices.some(c => c.startsWith(word.toLowerCase()));

/** Is this line a try to open `ftp`'s own prompt, whether or not it works? Lines typed for the sign-in may come behind it. The one-line form
 *  (`ftp HOST passive USER ...`) is not one, nor are a server's `ftp user`, `ftp rights` and `ftp file`. In configuration mode only
 *  `do ftp` or a bare `ftp HOST` counts, so that a pasted server configuration with a mistake in it is not taken for one. */
export function ftpAttempt(line, configuring = false) {
  const [command, host, mode, ...rest] = commandWords(line);
  if (!shortFor(command, "ftp") || startsOneOf(mode, ["active", "passive"])) return false;
  if (mode !== undefined && startsOneOf(host, ["user", "rights", "file"])) return false;
  if (!configuring || /^\s*do\s/i.test(line)) return true;
  return !!host && mode === undefined && !rest.length && !startsOneOf(host, ["user", "rights", "file"]);
}

/** Does this line start `ftp` or `nslookup`, each of which asks for more lines at its own prompt? */
export function startsClient(line) {
  const words = commandWords(line);
  return ftpAttempt(line) || words.length === 1 && shortFor(words[0], "nslookup");
}
