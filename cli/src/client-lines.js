// Which lines start a client with a prompt of its own (`ftp HOST`, `nslookup`) or a remote session (`telnet`, `ssh`), so that a console can
// treat what is typed behind them with care. The command table decides what a first word stands for: whatever shortening the parser takes is known here too.
import {compile, available, walk} from "./parser.js";
import {DEFINITIONS} from "../commands/index.js";

const table = compile(DEFINITIONS);
const computer = [...available(table, "user", "host"), ...available(table, "priv", "host")];
const serverConfig = available(table, "config", "server");
const ADDRESS = "192.0.2.1";   // stands for any host
const PASTED_PROMPT = /^\s*(?:[A-Za-z]:\\[^>]*|[^\s>#$]*)[>#$]\s*/;   // `PC> `, `C:\>` copied along with the line

const wordsOf = text => text.split(/[>|]/)[0].trim().split(/\s+/);
const spellings = line => [String(line), String(line).replace(PASTED_PROMPT, "")];
const opensFtp = words => !!walk(computer, words, {}).live?.some(x => x.c.handler.startsWith("tools.ftp:"));

/** Does this word stand for `ftp`? */
const meansFtp = word => !!word && opensFtp([word, ADDRESS]);

function tries(words, configuring, own) {
  if (words[0]?.toLowerCase() === "do") { words.shift(); configuring = false; }
  const [first, host, third] = words;
  if (!meansFtp(first)) return false;
  if (third !== undefined && opensFtp([first, ADDRESS, third])) return false;   // the one-line form, `ftp HOST passive USER ...`
  if (begins(words, "tools.ftp:", own)) return false;
  // In configuration mode without `do`, only a bare `ftp HOST`: a pasted server configuration with a mistake in it is not a sign-in.
  return !configuring || host !== undefined && words.length === 2;
}

/** Another command that begins this way, among them a server's `ftp user`, `ftp rights` and `ftp file`. */
function begins(words, handler, own) {
  return words.length > 1 && [own, serverConfig].some(commands => {
    const live = walk(commands, words, {}).live;
    return live?.length && !live.some(x => x.c.handler.startsWith(handler));
  });
}

/** Is this line a try to open `ftp`'s own prompt, whether or not it works? Lines typed for the sign-in may come behind it.
 *  `own` are the commands the console has where the line is typed. */
export function ftpAttempt(line, {configuring = false, own = computer} = {}) {
  return spellings(line).some(text => tries(wordsOf(text), configuring, own));
}

/** The forms of `telnet` and `ssh`, to know a shortened first word by. */
const REMOTE = {telnet: [ADDRESS], ssh: ["-l", "user", ADDRESS]};
const meansRemote = word => Object.keys(REMOTE).find(name => !!word &&
  !!walk(computer, [word, ...REMOTE[name]], {}).live?.some(x => x.c.handler === `session.remote:${name}`));

/** "telnet" or "ssh" when this line is a try to open a remote session, whether or not it works; otherwise null. */
export function remoteAttempt(line, {configuring = false, own = computer} = {}) {
  for (const text of spellings(line)) {
    const words = wordsOf(text);
    let config = configuring;
    if (words[0]?.toLowerCase() === "do") { words.shift(); config = false; }
    const name = meansRemote(words[0]);
    if (name && !begins(words, "session.remote:", own) && (!config || words.length === REMOTE[name].length + 1)) return name;
  }
  return null;
}

/** A line that did not run but may be `ftp` with a password on it (`ftp HOST passive USER PASSWORD lss`): it is not kept. */
export function mayHoldFtpPassword(line) {
  return spellings(line).some(text => {
    const words = text.trim().split(/\s+/);
    if (words[0]?.toLowerCase() === "do") words.shift();
    return meansFtp(words[0]) && (words.length > 2 || !!words[1]?.includes("@"));
  });
}

/** Does this line start `ftp` or `nslookup`, each of which asks for more lines at its own prompt? */
export function startsClient(line) {
  return ftpAttempt(line) || spellings(line).some(text => {
    const words = wordsOf(text);
    if (words[0]?.toLowerCase() === "do") words.shift();
    return words.length === 1 && !!walk(computer, words, {}).live?.some(x => x.c.tokens.length === 1 && x.c.handler === "tools.nslookup:open");
  });
}
