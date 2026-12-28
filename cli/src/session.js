// A CLI session on one device: modes, prompt, parsing, help, completion, pipes and `do`.
//
//   const s = createSession(backend, "R1");
//   s.exec("show ip route | json")  -> {output, changed, json?}   changed: null | "spec" (configuration) | "actions" (ping …)
//   s.help("show ip ?")             -> text listing what can come next
//   s.complete("sh")                -> {line: "show ", options: ["show"]}
//   s.prompt()                      -> "R1>"
//
// Every configuration command is all-or-nothing: the handler edits a copy of the model, the backend applies it,
// and if the backend refuses, the old configuration stays and the reason is printed.

import {monitoringTools} from "./monitoring.js";
import {igmpTools} from "./igmp.js";
import {dot1xExec} from "./dot1x.js";
import {phoneSummary} from "./cdp.js";
import {compile, available, walk, nextChoices, completions} from "./parser.js";
import {HANDLERS} from "./handlers.js";
import {SHOWS, pcFiles} from "./show.js";
import {pcLine} from "./pc-words.js";
import {ftpAttempt, mayHoldFtpPassword, remoteAttempt} from "./client-lines.js";
import {DEFINITIONS} from "../commands/index.js";
import {addressesOf6, clone, hostname, services, isLagName} from "./model.js";
import {syncBundles} from "./switchport.js";
import {management} from "./management.js";
import {copyRequest, copyQuestion, answerCopy} from "./file-operations.js";
import {markBoot} from "./inventory.js";
import {monitorExec, monitorHelp, monitorPrompt} from "./bootloader.js";
import {management as wire, aaaConfig, speed, addr6} from "./engine-modules.js";
import {TYPES, typeOf, parseRange, isIp} from "./types.js";
import {isStandardList} from "./classic.js";
import {models, logbus as logmod, pdu as pduMod} from "./engine-modules.js";
import {iotTools} from "./iot.js";

/** `interface range fa0/1 - 12` and `interface range g0/1 - 2, fa0/5`: the ranges are typed with spaces, so join everything after "range" into one word. */
const abbrOf = (w, full, min) => w.length >= min && full.startsWith(w.toLowerCase());
const joinRange = words => words.length > 3 && abbrOf(words[0], "interface", 2) && abbrOf(words[1], "range", 1) ? [words[0], words[1], words.slice(2).join("")] : words;
/** An interface name typed with a space (`interface port-channel 1`, `int fa 0/1`, `show interfaces g 0/0`) is one word. `interface vlan 1` has its own command. */
const joinName = words => {
  // A static route can name its exit port after the destination and mask (IPv6 uses a prefix).
  const start = words[0]?.toLowerCase() === "no" ? 1 : 0;
  const family = words[start]?.toLowerCase();
  if ((family === "ip" || family === "ipv6") && abbrOf(words[start + 1] ?? "", "route", 2)) {
    const prefix = family === "ipv6" || words[start + 2]?.includes("/");
    const port = start + (prefix ? 3 : 4);
    const type = words[port] ?? "";
    if ((abbrOf(type, "gigabitethernet", 1) || abbrOf(type, "serial", 1)) && /^\d+(?:\/\d+)+(?:\.\d+)?$/.test(words[port + 1] ?? ""))
      return [...words.slice(0, port), words[port] + words[port + 1], ...words.slice(port + 2)];
  }
  const dial = words.findIndex((w, i) => /^(dialer|lo|loopback)$/i.test(w) && /^\d+$/.test(words[i + 1] ?? ""));   // "ip route ... dialer 1" names Dialer1
  if (dial >= 0 && words[dial - 1]?.toLowerCase() !== "interface") words = [...words.slice(0, dial), words[dial] + words[dial + 1], ...words.slice(dial + 2)];
  const at = words.findIndex((w, i) => (abbrOf(w, "interfaces", 3) || abbrOf(w, "controllers", 4) || w.toLowerCase() === "passive-interface") && /^[a-z][a-z-]*$/i.test(words[i + 1] ?? "") && /^\d+([/.]\d+)*$/.test(words[i + 2] ?? ""));
  return at < 0 || (at === 0 && abbrOf(words[1], "vlan", 1)) ? words : [...words.slice(0, at + 1), words[at + 1] + words[at + 2], ...words.slice(at + 3)];
};

export const PROMPTS = {user: ">", priv: "#", config: "(config)#", "config-if": "(config-if)#", "config-router": "(config-router)#", "config-ospf": "(config-router)#", "config-ripng": "(config-router)#", "config-ospf6": "(config-router)#", "config-bgp": "(config-router)#", "config-eigrp": "(config-router)#", "config-eigrp-named": "(config-router)#", "config-eigrp-af": "(config-router-af)#", "config-eigrp-afi": "(config-router-af-interface)#", "config-eigrp-topo": "(config-router-af-topology)#",
  "config-vlan": "(config-vlan)#", "config-dhcp": "(config-dhcp)#", "config-dhcp6": "(config-dhcpv6)#", "config-acl6": "(config-ipv6-acl)#", "config-acl": "(config-acl)#", "config-cmap": "(config-cmap)#", "config-pmap": "(config-pmap)#", "config-pmap-c": "(config-pmap-c)#", "config-arp-nacl": "(config-arp-nacl)#", "config-line": "(config-line)#", "config-radius": "(config-radius-server)#", "config-tacacs": "(config-server-tacacs)#",
  "config-telephony": "(config-telephony)#", "config-ephone-dn": "(config-ephone-dn)#", "config-ephone": "(config-ephone)#",
  "config-isakmp": "(config-isakmp)#", "config-crypto-trans": "(cfg-crypto-trans)#", "config-crypto-map": "(config-crypto-map)#", "config-ipsec-profile": "(ipsec-profile)#", "config-ikev2-proposal": "(config-ikev2-proposal)#",
  "config-ikev2-policy": "(config-ikev2-policy)#", "config-ikev2-keyring": "(config-ikev2-keyring)#", "config-ikev2-keyring-peer": "(config-ikev2-keyring-peer)#", "config-ikev2-profile": "(config-ikev2-profile)#"};
const CONFIG_MODES = new Set(["config", "config-if", "config-router", "config-ospf", "config-ripng", "config-ospf6", "config-bgp", "config-eigrp", "config-eigrp-named", "config-eigrp-af", "config-eigrp-afi", "config-eigrp-topo", "config-vlan", "config-dhcp", "config-dhcp6", "config-acl", "config-acl6", "config-cmap", "config-pmap", "config-pmap-c", "config-arp-nacl", "config-line", "config-radius", "config-tacacs", "config-telephony", "config-ephone-dn", "config-ephone",
  "config-isakmp", "config-crypto-trans", "config-crypto-map", "config-ipsec-profile", "config-ikev2-proposal", "config-ikev2-policy", "config-ikev2-keyring", "config-ikev2-keyring-peer", "config-ikev2-profile"]);
const SELECTION = ["iface", "range", "pool", "vlan", "router", "acl", "acl6", "arpAcl", "line", "eigrpIf", "aaaServer", "ephoneDn", "ephone", "crypto", "pool6", "cmap", "pmap", "pclass"];
const PIPE_HELP = [
  ["json", "Format the original data as JSON"],
  ["include", "Keep lines matching a regular expression"],
  ["exclude", "Drop lines matching a regular expression"],
  ["begin", "Start at the first matching line"],
  ["section", "Keep matching blocks and their indented lines"],
];
const isComplete = (candidate, words) => candidate.complete || candidate.c.tokens.length === words.length;

// Teaching model: IOS-style filters use case-sensitive JavaScript regular expressions.
// A whitespace-delimited pipe outside a group or character class starts the next filter.
function splitPipes(text) {
  const separator = /\s+\|\s*/.exec(text);
  if (!separator) return [text];
  const parts = [text.slice(0, separator.index)];
  let start = separator.index + separator[0].length, group = 0, inClass = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\") { i++; continue; }
    if (ch === "[") inClass = true;
    if (ch === "]") inClass = false;
    if (inClass) continue;
    if (ch === "(") group++;
    if (ch === ")" && group) group--;
    if (ch === "|" && !group && /\s/.test(text[i - 1] || "") && (i === text.length - 1 || /\s/.test(text[i + 1]))) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

export function filterPatternStarted(text) {
  const parts = splitPipes(text);
  return parts.length > 1 && /^\s*(\S+)\s/.test(parts.at(-1)) && !/^j(?:s(?:o(?:n)?)?)?$/i.test(parts.at(-1).trimStart().split(/\s+/)[0]);
}

function parsePipes(pipes) {
  return pipes.map(pipe => {
    const [, word = "", pattern] = /^(\S+)(?:\s+([\s\S]+))?$/.exec(pipe.trim()) || [];
    const choices = PIPE_HELP.filter(([name]) => word && name.startsWith(word.toLowerCase()));
    if (choices.length > 1) throw new Error('Ambiguous command at "' + word + '" (' + choices.map(([name]) => name).join(", ") + ')');
    if (!choices.length) throw new Error('Invalid input filter "' + word + '". Use json, include, exclude, begin or section.');
    const [[name]] = choices;
    if (name === "json") {
      if (pattern) throw new Error("Invalid input after json");
      return {name};
    }
    if (!pattern) throw new Error("Incomplete command. " + name + " needs a regular expression.");
    try { return {name, regex: new RegExp(pattern)}; }
    catch { throw new Error("Invalid regular expression for " + name); }
  });
}

function filterOutput(out, json, {name, regex}) {
  if (name === "json") return JSON.stringify(json, null, 2);
  const lines = out.split("\n");
  const matches = line => regex.test(line);
  if (name === "include") return lines.filter(matches).join("\n");
  if (name === "exclude") return lines.filter(line => !matches(line)).join("\n");
  if (name === "begin") {
    const first = lines.findIndex(matches);
    return first < 0 ? "" : lines.slice(first).join("\n");
  }
  const sections = [];
  let selected = false;
  for (const line of lines) {
    if (!line.trim() || /^\s*!/.test(line)) { selected = false; continue; }
    if (!/^\s/.test(line)) selected = matches(line);
    if (selected) sections.push(line);
  }
  return sections.join("\n");
}

const compiled = new WeakMap();
const tableFor = defs => { if (!compiled.has(defs)) compiled.set(defs, compile(defs)); return compiled.get(defs); };

const registries = new WeakMap();

export function createSession(backend, device, {definitions = DEFINITIONS, mode = "user", authenticate = mode === "user", interactive = false, configurationFile = false, console = false} = {}) {
  if (models.isPlainBox(backend.kind?.(device))) throw new Error(`${device} is ${{hub: "a hub", modem: "a modem", cloud: "the provider's network"}[backend.kind(device)]}: it has no console and nothing to configure`);
  const table = tableFor(definitions), now = backend.now || Date.now;
  if (!registries.has(backend)) registries.set(backend, new Set());
  const registry = registries.get(backend);
  // Teaching model: terminal settings and recall belong to a console or remote session.
  const terminalDefaults = () => ({length: interactive ? 24 : 0, width: 80, historySize: 10});
  const frame = (name, mode, line, parent = null) => ({
    device: name, mode, lineType: line, parent, history: [], terminal: terminalDefaults(), lastInput: now(), auth: null, invalidate,
    boot: backend.bootCount?.(name),
  });
  const root = frame(device, mode, "console");
  let s = root, closed = false;
  const settings = () => management(backend.getConfig(s.device));
  const initialSettings = settings();
  /** Show the exec message only once the session can accept commands. */
  const banners = m => [m.banner, m.loginBanner, !s.auth && m.execBanner].filter(Boolean).join("\n");
  backend.initClock?.(device, initialSettings.clock);
  // Under aaa new-model the method list decides how a line signs in, whatever `login` says.
  const line = () => { const m = settings(), raw = m[s.lineType]; return m.aaa?.newModel ? {...raw, login: "aaa"} : raw; };
  /** Have the device itself check a login or `enable` (it may ask a server); the password travels in the action in its saved form. */
  const deviceCheck = (kind, username, password) => {
    if (!backend.run) return {ok: false, reason: "no method answered"};
    try { return backend.run(s.device, {do: "aaa", kind, line: s.lineType, username: username ?? "", sealed: wire.obscurePassword(password)}); }
    catch (e) { return {ok: false, reason: e.message}; }
  };
  const accounting = () => !!settings().aaa?.acct;
  /** The start of a signed-in session: its level, and whether its end has to be reported to the accounting server. */
  const signedIn = (result, username) => {
    s.username = username || null;
    if (result.level === 15) s.mode = "priv";
    s.accounted = accounting();
  };
  const signedOut = frame => {
    if (!frame.accounted || !backend.run || !backend.kind(frame.device)) return;
    frame.accounted = false;
    try { backend.run(frame.device, {do: "aaa", kind: "stop", line: frame.lineType, username: frame.username ?? ""}); } catch { /* the network cannot run: nothing to report */ }
  };
  const clearSelection = () => { for (const key of SELECTION) s[key] = null; };
  const trimHistory = () => s.history.splice(0, Math.max(0, s.history.length - s.terminal.historySize));
  /** Leaving configuration mode after changing something says so on the device's own log, as real gear does. */
  const announceConfig = () => {
    if (!s.configDirty) return;
    s.configDirty = false;
    backend.logbus?.configured(s.device, s.lineType === "console" ? "console by console" : `vty by ${s.username ?? "a remote user"}`);
  };
  const endConfig = () => {
    if (closed || s.auth || !CONFIG_MODES.has(s.mode)) return false;
    s.mode = "priv";
    clearSelection();
    announceConfig();
    return true;
  };
  /** A streamed ping or traceroute holds the console like a real router's: typed lines are not run until it ends or is aborted (Ctrl-Shift-6). Everything that ends it
   *  (last probe, abort, session close) releases the console, so the prompt always comes back. */
  const say = text => { if (!closed && notify) notify({text, synchronous: false}); };
  const releaseConsole = () => { running = null; for (const fn of [...idleListeners]) fn(); };
  function runStreamed(start, abortText) {
    const run = {abortText};
    running = run;
    const finish = summary => { if (running !== run) return; if (summary) say(summary); releaseConsole(); };
    try { start(run, finish); } catch (e) { if (running === run) running = null; throw e; }
  }
  /** Ctrl-Shift-6 (Ctrl-^): stop the running ping or traceroute: no more probes are sent, what happened so far is printed, the prompt returns. False when nothing was running. */
  function leaveTool() {
    s.tool?.client?.close();
    s.tool = null;
  }
  const abort = () => {
    if (interruptedLogin || s.tool) { interruptedLogin = null; leaveTool(); return true; }
    const run = running; if (!run) return false;
    running = null; run.cancel?.(); say(run.abortText()); releaseConsole(); return true;   // the probe in flight is cancelled with the host (Studio removes its action instead of leaving one that finishes silently)
  };
  const onIdle = fn => { idleListeners.add(fn); return () => idleListeners.delete(fn); };
  // Event and debug messages the live network produces while this session is open (backend.logbus, engine/src/logbus.js): the console shows
  // them when the console level lets them through; a remote session shows them after `terminal monitor`.
  let notify = null, unlisten = null, canStream = false, running = null;   // running: the streamed ping or traceroute that holds the console (see runStreamed)
  const idleListeners = new Set();   // canStream: the command being run took no pipe, so a ping or traceroute may print as replies arrive
  const onMessage = fn => {
    unlisten?.(); notify = fn; unlisten = null;
    const bus = backend.logbus;
    if (!fn || !bus) return () => {};
    unlisten = bus.listen("*", (msg, cfg) => {
      if (closed || !notify || msg.device !== s.device) return;
      const shown = s.lineType === "console" ? msg.toConsole : s.monitor && msg.severity <= (cfg.console ?? 7);
      if (shown) notify({text: bus.format(msg), message: msg, synchronous: !!line()?.loggingSynchronous});
    });
    return () => { unlisten?.(); unlisten = null; notify = null; };
  };
  const close = () => {
    leaveTool();
    for (let current = s; current; current = current.parent) { signedOut(current); registry.delete(current); }
    closed = true; running = null;
    unlisten?.(); unlisten = null;
  };
  function invalidate(entry) {
    if (entry === root) { close(); return; }
    for (; s && s !== entry.parent; s = s.parent) registry.delete(s);
    s.lastInput = now();
  }
  const disconnect = () => {
    if (!s.parent) { close(); return "Session closed."; }
    signedOut(s);
    registry.delete(s);
    const name = s.device;
    s = s.parent;
    s.lastInput = now();
    return `Returned from ${name}.`;
  };
  const idleAt = current => {
    if (!backend.kind(current.device)) return Infinity;
    const timeout = management(backend.getConfig(current.device))[current.lineType]?.execTimeout;
    return timeout ? current.lastInput + timeout * 1000 : Infinity;
  };
  const expire = () => {
    if (closed || now() < idleAt(s)) return "";
    return `Session expired after being idle. ${disconnect()}`;
  };
  const startConsole = enforce => {
    s.auth = null;
    s.monitorCount = 1;
    if (backend.stopped?.(s.device)) return;
    // a router or switch that started with no configuration asks this first
    if (enforce && console && !s.parent && backend.bootState?.(s.device).setup) { s.auth = {type: "setup", step: "setup", tries: 0}; return; }
    const cfg = line();
    if (enforce && cfg?.login === "aaa") {
      const m = settings(), prompt = aaaConfig.loginPrompt(m, s.lineType);
      if (prompt !== "none") { s.auth = {type: "console", login: "aaa", step: prompt, tries: 0}; return; }
      registry.add(s);
      if (m.aaa.acct || (m.aaa.exec && m.aaa.console)) { const result = deviceCheck("login", "", ""); if (result.ok) signedIn(result, ""); }
    } else if (enforce && (cfg?.login === "local" || (cfg?.login === "password" && cfg.password))) {
      s.auth = {type: "console", login: cfg.login, step: cfg.login === "local" ? "username" : "password", tries: 0};
    } else registry.add(s);
  };
  startConsole(authenticate);
  const greeting = banners(initialSettings);
  // The sign-in step ("username" or "password") a restart cut off, until the line typed for it has been taken; and whether this line left a sign-in on purpose.
  let interruptedLogin, leftLogin = false, signInRefused = false;
  /** The device was switched off or on, or restarted from somewhere else: this console begins again, and a session into it ends. */
  const sync = () => {
    while (!closed && backend.bootCount && s.boot !== backend.bootCount(s.device)) {
      if (s.tool?.step) interruptedLogin = s.tool.step;
      s.tool = null;
      if (s.parent) { registry.delete(s); s = s.parent; continue; }
      registry.delete(s);
      s.boot = backend.bootCount(s.device);
      s.mode = "user"; s.username = null; s.accounted = false; s.history.length = 0; s.terminal = terminalDefaults(); s.lastInput = now();
      clearSelection(); running?.cancel?.(); running = null;
      startConsole(true);
    }
  };
  const atConsole = () => console && !s.parent;
  const inMonitor = () => backend.stopped?.(s.device) === "monitor";
  const switchOn = () => {
    if (!atConsole()) return {out: "% The power switch is on the device itself: use its console."};
    if (!backend.power(s.device, true)) return {out: "The power is already on."};
    sync();
    return {out: startingText(), changed: "reload"};
  };
  const switchOff = () => {
    backend.power(s.device, false);
    sync();
    return {out: `${s.device} is off.`, changed: "reload"};
  };
  /** What the console shows as the device starts. */
  const startingText = () => [`${s.device} is starting.`,
    backend.bootState?.(s.device).interruptible ? "To interrupt the start, type break now." : "", banners(settings())].filter(Boolean).join("\n");
  const sessionView = {
    history: () => [...s.history],
    get mode() { return s.mode; },
    terminal: () => ({...s.terminal}),
    // the open SSH and Telnet connections of a device, from either end
    connections: name => [...registry].filter(entry => entry.tcp && now() < idleAt(entry)).flatMap(({tcp, device: target, parent, serverPeer, serverPeerPort}) => [
      ...(parent.device === name ? [{...tcp, state: "ESTABLISHED"}] : []),
      ...(target === name ? [{localAddress: tcp.remoteAddress, localPort: tcp.remotePort, remoteAddress: serverPeer, remotePort: serverPeerPort, state: "ESTABLISHED"}] : [])]),
    users: name => [...registry].filter(entry => entry.device === name && now() < idleAt(entry)).map(entry => ({
      line: entry.lineType, username: entry.username ?? null,
    })),
  };
  const kind = () => backend.kind(s.device);
  const ctx = () => ({kind: kind(), ports: () => backend.ports(s.device), canCreatePorts: backend.canCreatePorts ? backend.canCreatePorts(s.device) : false});

  /** "do …" in a configuration mode runs a privileged command. */
  const split = words => CONFIG_MODES.has(s.mode) && words.length && words[0].toLowerCase() === "do" ? {mode: "priv", words: words.slice(1)} : {mode: s.mode, words};
  const cmdsFor = m => available(table, m, kind(), services(backend.getConfig(s.device)).hardware?.model);
  const ambiguous = (r, words) => '% Ambiguous command at "' + words[r.at] + '" (' + r.options.join(", ") + ')';
  const invalid = (raw, at, reason = "unrecognized word") => {
    const unsupported = /^(?:no +|show +)?(vtp +pruning|spanning-tree +(?:mode +)?mst|qos|mls +qos|policy-map|class-map|service-policy)\b/i.exec(raw.trim());
    // class maps and policy maps exist on routers: a mistyped one there is an ordinary mistake
    const qos = /^(policy-map|class-map|service-policy)$/i.test(unsupported?.[1]);
    if (unsupported && !(qos && kind() === "router")) reason = qos ? "quality of service works on routers here" : unsupported[1]+" is not supported in this simulator";
    const token = [...raw.matchAll(/\S+/g)][at];
    return " ".repeat(prompt().length + (token?.index ?? raw.length)) + "^\n% Invalid input: " + reason;
  };
  const errorText = (r, words, raw, offset, cmds) => {
    if (r.error === "ambiguous") return ambiguous(r, words);
    const before = walk(cmds, words.slice(0, r.at), ctx());
    const ports = backend.ports(s.device).filter(p => !isLagName(p));
    if (!before.error && before.live.some(x => x.c.tokens[r.at]?.type === TYPES.ifname)) {
      const hw = services(backend.getConfig(s.device)).hardware;
      const hint = moduleHint(words[r.at]);
      if (hint) return hint;
      return invalid(raw, r.at + offset, `No interface ${words[r.at]} on ${s.device} (it has ${ports.length > 12 ? `${ports.length} ports, ${ports[0]} to ${ports[ports.length - 1]}` : ports.join(", ") || "none"})`);
    }
    if (!before.error && before.live.some(x => x.c.tokens[r.at]?.type === TYPES.ifrange)) {
      const hint = words[r.at].split(",").map(part => moduleHint(part.replace(/-\d+$/, ""))).find(Boolean);
      if (hint) return hint;
      return invalid(raw, r.at + offset, `Not a range of interfaces on ${s.device}: ${parseRange(words[r.at], ctx()).error}`);
    }
    return invalid(raw, r.at + offset);
  };

  /** The selected port whose module was taken out while this console was configuring it; else undefined. */
  function removedPort() {
    const chosen = [s.iface, ...(s.range || [])].filter(p => /^(GigabitEthernet|Serial)0\/\d+\/\d/.test(p || ""));
    if (!chosen.length || !models.moduleSlots(services(backend.getConfig(s.device)).hardware?.model).length) return undefined;
    const ports = backend.ports(s.device);
    return chosen.map(p => p.split(".")[0]).find(p => !ports.includes(p));
  }

  /** The sentence for a port of an empty module slot (or the FastEthernet0/0 no course router has), however it is abbreviated; else null. */
  function moduleHint(word) {
    const hw = services(backend.getConfig(s.device)).hardware, slots = models.moduleSlots(hw?.model);
    const m = /^([a-z]+)0\/(\d+)(?:\/(\d+))?(?:\.\d+)?$/i.exec(word);
    if (!slots.length || !m) return null;
    const [, type, slot, port] = m, names = Object.keys(hw.media);
    if (models.resolvePortName(names, word.replace(/\.\d+$/, ""))) return null;
    const missing = `% No interface ${word} on ${s.device} (it has ${names.join(", ")})`;
    if (port === undefined) return slot === "0" && abbrOf(type, "fastethernet", 1)
      ? `${missing} — the first Gigabit port is ${models.shortName(names[0]).replace(/^Gi/, "G")}.` : null;
    const card = abbrOf(type, "serial", 1) && +port < 2 ? "serial" : abbrOf(type, "gigabitethernet", 1) && port === "0" ? "Gigabit" : null;
    if (!card || !slots.includes(+slot)) return null;
    const fitted = names.find(n => new RegExp(`^[A-Za-z]+0/${slot}/`).test(n));
    return `${missing} — ${fitted ? `slot ${slot} holds a ${/^Serial/.test(fitted) ? "serial" : "Gigabit"} module` : `fit a ${card} module in slot ${slot}`}.`;
  }

  function trunkError() {
    if (models.isLayer2({kind: kind(), model: services(backend.getConfig(s.device)).hardware?.model}))
      return "% This switch always uses 802.1Q on trunks. You cannot choose another format.";
    if (/^(vlan|loopback)/i.test(s.iface)) return "% Choose a switch port to set trunk encapsulation.";
  }

  function run(c, values, m) {
    if (c.handler === "course.trunk") {
      const error = trunkError();
      if (error) return {out: error};
    }
    const cut = c.handler.indexOf(":"), name = cut < 0 ? c.handler : c.handler.slice(0, cut), param = cut < 0 ? undefined : c.handler.slice(cut + 1);
    if (c.layer3 && kind() === "switch") {   // a routing command: not for a layer 2 switch, and the protocols need `ip routing`
      const svc = services(backend.getConfig(s.device));
      // its own traffic still needs a way out: IPv6 has no default-gateway command, so the default route stands in for it
      const own = name === "static6.add" && values[0] === "::/0";
      if (name === "course.dhcp" && models.isLayer2({kind: "switch", model: svc.hardware?.model})) return {out: "% This switch model has no DHCP server or relay to turn on or off."};
      if (!own && models.isLayer2({kind: "switch", model: svc.hardware?.model})) return {out: "% This switch works at layer 2 only. Routing needs an L3-24 switch or a router."};
      const port = m === "config-if" && /^(hsrp|vrrp|ospf|ip-ospf|eigrp)\./.test(name) && (s.range?.[0] ?? s.iface);
      if (port && !/^(vlan|loopback)\d+$/i.test(port) && !backend.getConfig(s.device).interfaces?.interface?.[port]?.["openpacketrouter:routed"])
        return {out: `% ${port} is a switch port: this goes on a VLAN interface or a routed port (no switchport)`};
      if (/^(ospf\.enter|ospf\.if-area|rip\.enter|eigrp\.enter)/.test(name) && svc.ipRouting === false) return {out: "% Routing is off on this switch: turn it on first with ip routing"};
    }
    if (name.startsWith("show.")) {
      const model = backend.getConfig(s.device);
      return {kind: "show", ...SHOWS[name]({model, session: sessionView, kind: kind(), device: s.device, backend, ports: () => backend.ports(s.device), state: () => backend.state(s.device) || {}}, values, param)};
    }
    if (name.startsWith("session.") || name.startsWith("tools.")) return SESSION[name](values, param, m);
    const h = HANDLERS[name];
    if (!h) return {out: `% No handler ${name} (a bug in the command definitions)`};
    if (m === "config-if" && c.tokens[0]?.lit !== "no" && param !== "autonomous/true" && /^(relay\.add|dhcp6\.(server|use|relay|client|router-client)|ipv6\.nd\.(?!remove)[\w.-]+|hsrp\.version|linkdelay\.set|eigrp\.(hello|hold))$/.test(name)
        && [s.iface, ...(s.range || [])].some(x => /^Loopback/.test(x)))
      return {out: "% This setting does not apply to a loopback."};
    if (m === "config-if" && /^(ipv6|ospf6|acl6|dhcp6)\./.test(name) && c.tokens[0]?.lit !== "no" && [s.iface, ...(s.range || [])].some(x => /^Tunnel\d+$/.test(x || "")))
      return {out: "% IPv6 over a tunnel is not modeled yet"};
    const before = backend.getConfig(s.device), model = clone(before);
    const sel = Object.fromEntries(SELECTION.map(key => [key, m === "config" && s.mode !== m ? null : s[key]]));
    // In `interface range`, every interface command runs once per port, on the same copy of the model: all of them or none.
    const each = m === "config-if" && s.range ? s.range : [null];
    const notes = [];   // a handler may return {out}: a line to tell the user about what it did on its own ("VLAN 30 does not exist: creating it")
    for (const port of each) {
      if (port) sel.iface = port;
      try { const r = h({model, s: sel, remarks: s.remarks ||= {}, kind: kind(), device: s.device, lineRate: port => backend.lineRate?.(s.device, port), cabled: () => !!backend.cabled?.(s.device), state: () => backend.state(s.device) || {}, fromFile: configurationFile}, values, param); if (r?.out) notes.push(r.out); } catch (e) { if (e.badWord) return {out: `% Invalid input detected: ${e.message}`, badWord: e.badWord}; return {out: `% ${port && !e.message.startsWith(port + " ") ? port + ": " : ""}${e.message}`}; }
    }
    if (each[0]) sel.iface = s.iface;
    if (m === "config-if" && kind() === "switch" && sel.iface) {
      const ports = each[0] ? each : [sel.iface], bundle = ports.find(p => isLagName(p));
      if (bundle && /^(portsec|storm)\./.test(name)) return {out: `% ${bundle}: port security and storm control are not available on a port-channel`};
      notes.push(...syncBundles(model, ports, name));
    }
    let changed = null;
    if (JSON.stringify(model) !== JSON.stringify(before)) {
      const errs = backend.setConfig(s.device, model, {hostnameOnly: name === "system.hostname" || name === "undo.hostname"});
      if (errs.length) return {out: errs.map(e => `% ${e}`).join("\n")};
      changed = "spec";
    }
    if (changed && CONFIG_MODES.has(m)) s.configDirty = true;
    if (name === "management.clock") backend.resetClock?.(s.device);
    const {pending, ...selection} = sel;
    Object.assign(s, selection);
    if (pending) s.auth = pending;   // the command takes more lines (a banner)
    if (c.enter) s.mode = c.enter; else if (CONFIG_MODES.has(m)) s.mode = m;   // `do` (m is priv) leaves the config mode alone
    return notes.length ? {changed, out: [...new Set(notes)].join("\n")} : {changed};
  }

  function flashDone(result, loaded) {
    if (!result.ok) return {out: `% Copy failed. ${result.error.replace(/\.$/, "")}.`};
    return {out: `Copied ${result.bytes} bytes.`, changed: loaded ? "spec" : "actions"};
  }

  // The extended ping dialog: `ping` alone asks one question at a time. A blank answer takes the value in brackets.
  const PING_STEPS = [
    {key: "protocol", ask: "Protocol [ip]: ", check: v => ["", "ip", "ipv6"].includes(v.toLowerCase()) || "Answer ip or ipv6."},
    {key: "target", ask: "Target address: ", check: v => isIp(v) || addr6.isIp6(v) || "Enter an IP address."},
    {key: "repeat", ask: "Repeat count [5]: ", check: v => v === "" || (/^\d+$/.test(v) && +v >= 1 && +v <= 10000) || "A number from 1 to 10000."},
    {key: "size", ask: "Data bytes [16]: ", check: v => v === "" || (/^\d+$/.test(v) && +v >= 1 && +v <= 1472) || "A number from 1 to 1472."},
    {key: "timeout", ask: "Timeout in seconds [2]: ", check: v => ["", "2"].includes(v) || "Only the timeout of 2 seconds is available."},
    {key: "extended", ask: "Extended commands [n]: ", check: v => /^(|y|yes|n|no)$/i.test(v) || "Answer y or n."},
    {key: "source", ask: "Source address or interface: ", when: a => /^y/i.test(a.extended), check: () => true},
    {key: "tos", ask: "Type of service [0]: ", when: a => /^y/i.test(a.extended), check: v => ["", "0"].includes(v) || "Only type of service 0 is available."},
    {key: "df", ask: "Set DF bit in IP header? [no]: ", when: a => /^y/i.test(a.extended), check: v => /^(|y|yes|n|no)$/i.test(v) || "Answer yes or no."},
    {key: "validate", ask: "Validate reply data? [no]: ", when: a => /^y/i.test(a.extended), check: v => /^(|n|no)$/i.test(v) || "Checking reply data is not available."},
    {key: "pattern", ask: "Data pattern [0xABCD]: ", when: a => /^y/i.test(a.extended), check: v => v === "" || "The data pattern cannot be changed: press Enter."},
    {key: "options", ask: "Loose, Strict, Record, Timestamp, Verbose [none]: ", when: a => /^y/i.test(a.extended), check: v => ["", "none"].includes(v.toLowerCase()) || "IP options are not available: press Enter."},
    {key: "sweep", ask: "Sweep range of sizes [n]: ", check: v => /^(|n|no)$/i.test(v) || "Sweeping sizes is not available."},
  ];
  function respondPing(raw) {
    const auth = s.auth, value = raw.trim(), step = PING_STEPS[auth.step];
    const good = step.check(value);
    if (good !== true) { s.auth = null; return {output: `% ${good}`, changed: null}; }
    auth.answers[step.key] = value;
    do auth.step++; while (PING_STEPS[auth.step]?.when && !PING_STEPS[auth.step].when(auth.answers));
    if (auth.step < PING_STEPS.length) return {output: "", changed: null};
    s.auth = null;
    const a = auth.answers, words = [a.repeat && `repeat ${a.repeat}`, a.size && `size ${a.size}`, a.source && `source ${a.source}`, /^y/i.test(a.df || "") && "df-bit"].filter(Boolean).join(" ");
    const r = SESSION["tools.ping"]([a.target, words]);
    return {output: r.out || "", changed: r.changed || null};
  }

  function finishCopy(copy) {
    if (!backend.copyFile) return {out: "% TFTP is unavailable in this session."};
    const result = backend.copyFile(s.device, copy);
    if (!result.ok) return {out: `% Copy failed. ${result.error.replace(/\.$/, "")}.`, changed: result.changed ? "spec" : null};
    return {out: `Copied ${result.bytes} bytes.`, changed: result.changed ? "spec" : null};
  }

  /** The IPv6 address a port sends from: the configured one, else one it got by itself (router advertisements or DHCPv6). */
  const address6 = name => addressesOf6(backend.getConfig(s.device).interfaces.interface[name] || {})[0]?.ip
    ?? (backend.state(s.device).addresses6 || []).find(a => a.interface === name)?.addresses.find(a => a.state === "preferred")?.address.split("/")[0];

  const noServer = "No DNS server configured. Type server followed by its address.";
  const ftpHelp = "dir or ls, get NAME, put NAME, delete NAME, rename OLD NEW, help or ?, quit or bye";
  const ftpError = error => "% " + (({refused: "No FTP service at this address", reset: "Connection closed",
    unreachable: "Address unreachable", "no route": "Address unreachable"})[error] || error || "FTP unavailable");

  function toolLine(raw) {
    const tool = s.tool, text = raw.trim();
    if (raw === "\x03") { leftLogin = !!tool.step; abort(); return {}; }
    if (!tool.client) {
      if (/^(exit|quit)$/i.test(text)) { leaveTool(); return {}; }
      const server = /^server\s+(\S+)$/i.exec(text)?.[1];
      if (server && !isIp(server) && !addr6.isIp6(server) && TYPES["nslookup-name"].test(server)) {
        if (!tool.server) return {out: noServer};
        const answer = SESSION["tools.nslookup"]([server, tool.server]);
        if (!answer.json?.ok) return answer;
        tool.server = answer.json.address;
        return {out: "Server: " + tool.server, changed: "actions"};
      }
      if (server && (isIp(server) || addr6.isIp6(server))) { tool.server = server; return {out: "Server: " + server}; }
      const type = /^set\s+type=(a|aaaa|cname|mx|ns|ptr|txt)$/i.exec(text)?.[1];
      if (type) { tool.type = type.toUpperCase(); return {}; }
      if (!TYPES["nslookup-name"].test(text)) return {out: "Enter a name, address, server NAME, server ADDRESS, set type=TYPE or quit."};
      if (!tool.server) return {out: noServer};
      if (isIp(text) || addr6.isIp6(text)) return SESSION["tools.nslookup"]([text, tool.server]);
      return SESSION["tools.nslookup"](tool.type ? [tool.type, text, tool.server] : [text, tool.server], tool.type);
    }
    if (!text && tool.step !== "password") return {};   // nothing to do at ftp>, and Username: simply asks again
    if (tool.step === "username" && /^(quit|bye)$/i.test(text)) { leftLogin = true; leaveTool(); return {}; }
    if (tool.step) {
      const login = tool.step === "username";
      const r = tool.client.send(login ? {operation: "user", user: text} : {operation: "pass", password: raw});
      if (r.lost) leaveTool();
      else {
        signInRefused = !r.ok;
        tool.step = !r.ok ? "username" : login ? "password" : null;
        tool.prompt = !r.ok ? "Username: " : login ? "Password: " : "ftp> ";
      }
      return {out: r.ok ? r.message : ftpError(r.error)};
    }
    const [word, name, to, extra] = text.split(/\s+/);
    const op = word.toLowerCase();
    if (op === "quit" || op === "bye") {
      const r = tool.client.send({operation: "quit"});
      leaveTool();
      return {out: r.ok ? r.message : ftpError(r.error)};
    }
    const operation = op === "dir" ? "ls" : op;
    if (!["ls", "get", "put", "delete", "rename"].includes(operation) || extra ||
        !!name !== (operation !== "ls") || !!to !== (operation === "rename")) return {out: ftpHelp};
    return SESSION["tools.ftp"]([null, null, null, null, name, to], operation);
  }

  const SESSION = {
    "session.flash-save": ([path], config) => {
      const name = (path ?? "").replace(/^flash:\/?/i, "");
      if (!name) { s.auth = {type: "flash-name", config}; return {}; }
      return flashDone(backend.flashCopy(s.device, {config}, {flash: name}), false);
    },
    "session.flash-load": ([path], config) => {
      const name = (path ?? "").replace(/^flash:\/?/i, "");
      if (!name) { s.auth = {type: "flash-name", config, load: true}; return {}; }
      return flashDone(backend.flashCopy(s.device, {flash: name}, {config}), true);
    },
    "session.flushdns": () => ({out: "This computer keeps no DNS cache: every name is asked of the server again."}),
    "session.ping-usage": () => ({out: "Usage: ping ADDRESS, ping -n COUNT ADDRESS, ping -t ADDRESS, ping -4 NAME"}),
    "tools.pc-ping": (values, forever) => {
      if (forever !== "forever") return SESSION["tools.ping"]([values[1], `repeat ${values[0]}`]);
      if (canStream && notify && backend.streaming?.()) return SESSION["tools.ping"]([values[0], "repeat 10000"]);
      const r = SESSION["tools.ping"]([values[0]]);
      return {...r, out: `${r.out}\n-t sends requests until you stop them. Here four were sent; use ping -n COUNT for more.`};
    },
    "session.ping-dialog": () => { s.auth = {type: "ping", step: 0, answers: {}}; return {}; },
    "session.tftp-copy": (values, form) => {
      const args = values.values();
      const [from, to] = form.split(" ").map(token => token === "$" ? args.next().value : token);
      const copy = copyRequest(from, to);
      if (!copyQuestion(copy)) return finishCopy(copy);
      s.auth = {type: "copy", copy};
      return {};
    },
    "session.delete-flash": ([path], file) => {   // `delete vlan.dat` names its file itself
      if (!backend.deleteFlash) return {out: "% Flash is unavailable in this session."};
      if ((file ?? path.slice(6)).toLowerCase() === "vlan.dat" && backend.kind(s.device) === "switch") { s.auth = {type: "vlan-dat", step: "name"}; return {}; }
      backend.deleteFlash(s.device, path.slice(6));
      return {out: `Deleted ${path}.`, changed: "spec"};
    },
    "session.terminal": ([value], setting) => {
      s.terminal[setting] = value;
      trimHistory();
      return {};
    },
    "session.enable": () => {
      if (s.mode === "priv") return {};
      if (settings().aaa?.enable) { s.auth = {type: "enable", aaa: true, step: "password", tries: 0}; return {}; }
      const credential = settings().enable;
      if (!credential) { s.mode = "priv"; return {}; }
      s.auth = {type: "enable", step: "password", tries: 0};
      return {};
    },
    "session.disable": () => { s.mode = "user"; return {}; },
    "session.phone": ([number], op) => {   // the keypad of an IP phone (engine/src/phonecall.js)
      const r = backend.application(s.device, {do: "phone", op, ...(number ? {number} : {})});
      if (!r.ok) return {out: `% ${r.error}`};
      return {out: phoneSummary(backend.state(s.device).phone)};
    },
    "session.configure": () => { s.mode = "config"; return {out: "Configuring from the terminal. Type end or press Ctrl-Z to finish."}; },
    "session.exit": () => {
      if (s.mode === "user" || s.mode === "priv") return {out: disconnect()};
      const up = {"config-eigrp-af": "config-eigrp-named", "config-eigrp-afi": "config-eigrp-af", "config-eigrp-topo": "config-eigrp-af", "config-ikev2-keyring-peer": "config-ikev2-keyring", "config-pmap-c": "config-pmap"}[s.mode];   // EIGRP named mode nests three levels
      if (up) { s.mode = up; return {}; }
      if (s.mode === "config") { s.mode = "priv"; announceConfig(); } else { s.mode = "config"; clearSelection(); }
      return {};
    },
    "session.end": () => { endConfig(); return {}; },
    "session.write": () => {
      if (backend.saveStartup) {
        backend.saveStartup(s.device);
        return {out: "Configuration saved.", changed: "spec"};
      }
      if (!backend.save) return {out: "% Startup configuration cannot be saved in this session."};
      return {out: backend.save() === false ? "% Saving failed." : "Configuration saved."};
    },
    "session.load-startup": () => {
      if (!backend.loadStartup) return {out: "% Startup configuration cannot be loaded in this session."};
      if (!backend.loadStartup(s.device)) return {out: "No startup configuration is saved."};
      return {out: "Running configuration replaced by the saved one.", changed: "spec"};
    },
    "session.erase-startup": () => {
      backend.eraseStartup(s.device);
      return {out: "Startup configuration erased.", changed: "spec"};
    },
    // reload asks first, as real gear does: offer to save when the running settings differ from the saved ones, then confirm the restart.
    // The questions are answered on the next lines (like a password), so a batch or a test confirms by sending the answer line.
    "session.reload": () => {
      const modified = backend.unsaved?.(s.device) === true;
      s.auth = {type: "confirm", step: modified ? "save" : "proceed", tries: 0};
      return {out: modified ? "System configuration has been modified." : ""};
    },
    "session.power-on": () => switchOn(),
    "session.config-register": ([value]) => {
      backend.setRegister(s.device, value);
      return {out: `The configuration register is ${value} from the next reload.`, changed: "spec"};
    },
    "session.config-register-off": () => { backend.setRegister(s.device, "0x2102"); return {out: "", changed: "spec"}; },
    "session.rename-config": (values, from) => {
      const other = from === "old" ? "text" : "old";
      backend.renameStartup(s.device, `flash:config.${from}`, `flash:config.${other}`);
      return {out: "", changed: "spec"};
    },
    "session.power-off": () => {
      if (!atConsole()) return {out: "% The power switch is on the device itself: use its console."};
      if (!backend.power) return {out: "% This device has no power switch here."};
      if (["router", "switch"].includes(kind()) && backend.unsaved(s.device)) {
        s.auth = {type: "confirm", then: "power", step: "save", tries: 0};
        return {out: "System configuration has been modified."};
      }
      return switchOff();
    },
    "session.reload-now": () => {
      const name = backend.reload(s.device);
      markBoot(backend, s.device);
      const rebooting = s;
      for (const entry of [...registry]) if (entry !== rebooting && entry.device === s.device && entry.invalidate !== invalidate && registry.has(entry))
        entry.invalidate(entry);
      if (s.parent) return {out: `Reloaded ${name}. ${disconnect()}`, changed: "reload"};
      s.mode = "user"; s.lastInput = now(); s.username = null; s.history.length = 0; s.terminal = terminalDefaults(); registry.delete(s); clearSelection();
      s.boot = backend.bootCount?.(s.device);
      startConsole(true);
      return {out: [`Reloaded ${name}.`, banners(settings()), console && backend.bootState?.(s.device).interruptible ? "To interrupt the start, type break now." : ""].filter(Boolean).join("\n"), changed: "reload"};
    },
    "session.remote": (values, protocol) => {
      const [username, dst] = protocol === "ssh" ? values : [undefined, values[0]];
      const result = backend.run(s.device, {do: "management", stage: "probe", protocol, dst});
      if (!result.ok) return {out: `% ${protocol.toUpperCase()} connection failed: ${pduMod.errorWords(result.error)}.`, changed: "actions"};
      const step = protocol === "telnet" && result.login === "local" ? "username" : "password";
      s.auth = {type: "remote", protocol, dst, step, username, tries: 0, login: result.login, aaa: result.aaa, salts: result.salts, limits: result.limits, started: now()};
      if (result.login !== "none") return {changed: "actions"};
      const opened = remoteSignIn("");   // the device asks nothing
      return {out: opened.output, changed: "actions"};
    },
    // debug output (teaching model): the live network's own trace of one subsystem goes to this device's console while the switch is on
    "session.debug": (values, flag) => {
      const bus = backend.logbus;
      if (!bus) return {out: "% There is no live network to debug here."};
      backend.network?.();
      bus.setDebug(s.device, flag, true);
      return {out: logmod.DEBUGS[flag].show};
    },
    "session.debug-off": (values, flag) => {
      const bus = backend.logbus;
      if (!bus) return {out: "% There is no live network to debug here."};
      bus.setDebug(s.device, flag, false);
      return {out: `${logmod.DEBUGS[flag].show.replace(/ is on$/, "")} is off`};
    },
    "session.dot1x-clear": ([name]) => ({out: dot1xExec(backend, s.device, "clear", name)}),
    "session.dot1x-reauthenticate": ([name]) => ({out: dot1xExec(backend, s.device, "again", name)}),
    "session.undebug-all": () => { backend.logbus?.clearDebug(s.device); return {out: "All debug output is off."}; },
    "session.clear-logging": () => { backend.logbus?.clearHistory(s.device); return {out: "Log buffer cleared."}; },
    "session.monitor": (values, on) => { s.monitor = on === "on"; return {out: ""}; },
    "session.wait": ([seconds]) => {
      if (!backend.advance) return {out: "% You cannot advance the simulation clock from this console."};
      const t = backend.advance(seconds);
      return {out: `Simulated time is now ${(+t).toFixed(1)} s.`, changed: "actions"};
    },
    "session.clear": (values, what) => {
      if (!backend.clear) return {out: "% Nothing to clear."};
      const n = backend.clear(s.device, what, values[0]);
      const words = {nat: ["NAT translation", "NAT translations"], arp: ["neighbor entry", "neighbor entries"], mac: ["MAC address entry", "MAC address entries"], counters: ["counter", "counters"], cdp: ["CDP neighbor", "CDP neighbors"], firewall: ["firewall connection", "firewall connections"], ids: ["intrusion alert or block", "intrusion alerts and blocks"], bgp: ["BGP session", "BGP sessions"], "crypto-sa": ["IPsec security association", "IPsec security associations"], "crypto-isakmp": ["ISAKMP security association", "ISAKMP security associations"], "crypto-ikev2": ["IKEv2 security association", "IKEv2 security associations"], eigrp: ["EIGRP process", "EIGRP processes"], ospf: ["OSPF process", "OSPF processes"], "nat-statistics": ["set of NAT counters", "sets of NAT counters"], neighbors6: ["IPv6 neighbor entry", "IPv6 neighbor entries"], "crypto-counters": ["set of counters", "sets of counters"], "cdp-counters": ["CDP counter set", "CDP counter sets"]}[what];
      return {out: `Cleared ${n} ${words[n === 1 ? 0 : 1]}.`, changed: "actions"};
    },
    "session.clear-acl": ([name]) => {
      if (!backend.clear) return {out: "% This backend keeps no live tables to clear."};
      let n; try { n = backend.clear(s.device, "acl", name); } catch (e) { return {out: "% " + e.message}; }
      return {out: `Cleared the match counters of ${n} rule${n === 1 ? "" : "s"}.`, changed: "actions"};
    },
    "tools.ping": ([ip, options = ""]) => {
      const opt = {repeat: ["router", "switch"].includes(kind()) ? 5 : 4}, seen = new Set(), w = options.split(/\s+/).filter(Boolean);
      for (let k = 0; k < w.length; k += 2) {
        if (w[k].length >= 2 && "df-bit".startsWith(w[k].toLowerCase())) { opt.df = true; k--; continue; }   // a flag: no value after it
        const key = ["repeat", "size", "source"].find(x => x.startsWith(w[k].toLowerCase())), val = w[k + 1];
        if (!key) return {out: `% Unknown ping option "${w[k]}": use repeat COUNT, size BYTES, source ADDRESS|INTERFACE, df-bit`};
        if (val === undefined) return {out: `% ${key} needs a value`};
        if (seen.has(key)) return {out: `% ${key} was given twice`};
        seen.add(key);
        if (key === "source") opt.source = val;
        else {
          const n = /^\d+$/.test(val) ? +val : NaN, [lo, hi] = key === "repeat" ? [1, 10000] : [1, 1472];
          if (!(n >= lo && n <= hi)) return {out: `% ${key} is a whole number from ${lo} to ${hi}`};
          opt[key] = n;
        }
      }
      // a link-local address is reached through an interface, so there the source names the link
      if (/^fe[89ab]/i.test(ip) && ip.includes(":") && opt.source !== undefined && !opt.source.includes(":")) {
        const name = models.resolvePortName(backend.ports(s.device), opt.source);
        if (!name) return {out: `% No interface ${opt.source} on ${s.device}`};
        opt.iface = name; delete opt.source;
      }
      if (opt.source !== undefined) {   // an interface name stands for its address
        if (ip.includes(":")) {
          if (!opt.source.includes(":")) {
            const name = models.resolvePortName(backend.ports(s.device), opt.source);
            const address = address6(name);
            if (!address) return {out: "% Choose an interface with an IPv6 address"};
            opt.source = address;
          }
        } else
        if (!/^\d+\.\d+\.\d+\.\d+$/.test(opt.source)) {
          const name = models.resolvePortName(backend.ports(s.device), opt.source), live = (backend.state(s.device).interfaces || []).find(i => i.name === name);
          if (!name) return {out: `% ${opt.source} is neither an IPv4 address nor an interface of ${s.device}`};
          if (!live?.address) return {out: `% ${name} has no IPv4 address to send from`};
          opt.source = live.address.split("/")[0];
        }
      }
      const summary = (sent, answered) => `ping ${ip}: ${sent} sent, ${answered} answered (${Math.round(100 * answered / sent)}% success)`;
      const line = r => r.ok ? `Reply from ${r.from}: time ${r.rtt_ms} ms` : r.from ? `${r.from} says: ${r.error}` : `No answer (${r.error})`;
      // Simulation mode (backend.streaming): the ping does not block. Each echo request is a paused PDU; its line is printed when its answer (or its timeout) arrives
      // as the learner steps the network or lets the clock run, and the summary when the last one is done.
      if (canStream && notify && backend.streaming?.() && (/^\d+\.\d+\.\d+\.\d+$/.test(ip) || ip.includes(":"))) {
        const device = s.device, got = [];
        let waiting = false, inflight = null;
        say(`Sending ${opt.repeat} ICMP echo request${opt.repeat === 1 ? "" : "s"} to ${ip}. Press Ctrl-Shift-6 to stop.`);
        try {
          runStreamed((run, finish) => {
            run.cancel = () => inflight?.cancel?.();
            const probe = () => {
              waiting = true; inflight = null; let ended = false;
              const h = backend.stream(device, {do: "ping", dst: ip, ...(opt.size !== undefined ? {size: opt.size} : {}), ...(opt.source !== undefined ? {source: opt.source} : {}), ...(opt.df ? {df: true} : {}), ...(opt.iface ? {iface: opt.iface} : {})}, r => {
                ended = true; if (running !== run) return;   // aborted: a late answer is dropped
                waiting = false; got.push(r); say(line(r));
                if (got.length < opt.repeat) probe(); else finish(summary(got.length, got.filter(x => x.ok).length));
              });
              if (!ended) inflight = h;
            };
            probe();
          }, () => `ping ${ip}: stopped by Ctrl-Shift-6 before it finished. ${got.length + (waiting ? 1 : 0)} of ${opt.repeat} sent, ${got.filter(x => x.ok).length} answered${waiting ? " (the last request had no answer yet and is cancelled)" : ""}; the rest were not sent.`);
        } catch (e) { return {out: `% ${e.message}`}; }
        return {out: "", changed: "actions"};
      }
      const results = [];
      for (let k = 0; k < opt.repeat; k++) {
        let r; try { r = backend.run ? backend.run(s.device, {do: "ping", dst: ip, ...(opt.size !== undefined ? {size: opt.size} : {}), ...(opt.source !== undefined ? {source: opt.source} : {}), ...(opt.df ? {df: true} : {}), ...(opt.iface ? {iface: opt.iface} : {})}) : null; } catch (e) { return {out: `% ${e.message}`}; }
        if (!r) return {out: "% ping is not available in this session."};
        if (r.error && !r.from && /is not an address of/.test(r.error)) return {out: `% ${r.error}`};
        // a host name is asked of the name server first (a real DNS query); a lookup that fails says why and ends the command
        if (r.resolved === false) return {out: `ping ${ip}: ${r.error}`, changed: "actions", json: r};
        results.push(r);
      }
      const named = results[0].name ? `${results[0].name} is ${results[0].address} (name server ${results[0].server} answered)\n` : "";
      const answered = results.filter(r => r.ok).length;
      // a long run prints the first answers and the count, not thousands of lines
      const shown = results.length <= 100 ? results.map(line) : [...results.slice(0, 5).map(line), `... ${results.length - 5} more requests`];
      const text = `${named}${shown.join("\n")}\n${summary(results.length, answered)}`;
      return {out: text, changed: "actions", json: results.length === 1 ? results[0] : {ok: answered === results.length, sent: results.length, answered, results}};
    },
    "tools.speedtest": ([address]) => {
      let r; try { r = backend.run ? backend.run(s.device, {do: "speedtest", dst: address}) : null; } catch (e) { return {out: `% ${e.message}`}; }
      if (!r) return {out: "% speedtest is not available in this session."};
      return {out: speed.speedText(r, address), changed: "actions", json: r};
    },
    "tools.traceroute": ([ip, from]) => {
      let source, iface;
      if (from) {
        const name = models.resolvePortName(backend.ports(s.device), from);
        if (!name) return {out: `% No interface ${from} on ${s.device}`};
        if (/^fe[89ab]/i.test(ip) && ip.includes(":")) iface = name;   // a link-local address is reached through an interface: the source names the link
        else if (ip.includes(":")) {
          source = address6(name);
          if (!source) return {out: "% Choose an interface with an IPv6 address"};
        } else {
          source = (backend.state(s.device).interfaces || []).find(i => i.name === name)?.address?.split("/")[0];
          if (!source) return {out: `% ${name} needs an IPv4 address.`};
        }
      }
      // a hop is a router that answered "time exceeded" (a normal hop), the destination, or something that refused or could not forward: say which
      const note = h => h.kind === "time exceeded" ? "" : h.kind === "reached" ? "  (destination reached)" : h.kind === "no answer" ? "  (no answer)" : `  (stopped here: ${h.kind})`;
      const hopLine = (h, i) => `${String(i + 1).padStart(3)}  ${h.from ?? "*"}${note(h)}`;
      const endLine = hops => {
        const last = hops.at(-1);
        return hops.some(h => h.kind === "reached") ? `Destination ${ip} reached.` : `Destination ${ip} was not reached${last?.from && !["time exceeded", "no answer"].includes(last.kind) ? `: ${last.from} said ${last.kind}` : ""}.`;
      };
      // Simulation mode: one probe per hop, each a paused PDU (TTL 1, 2, 3 ...); a hop's line is printed when its answer or timeout arrives, as the network is stepped.
      if (canStream && notify && backend.streaming?.() && (/^\d+\.\d+\.\d+\.\d+$/.test(ip) || ip.includes(":"))) {
        const device = s.device, hops = [], maxHops = 8;
        say(`Route to ${ip}. Press Ctrl-Shift-6 to stop.`);
        try {
          runStreamed((run, finish) => {
            run.cancel = () => inflight?.cancel?.();
            let inflight = null;
            const probe = () => { inflight = null; let ended = false; const sh = backend.stream(device, {do: "ping", dst: ip, source, ...(iface ? {iface} : {}), ttl: hops.length + 1, timeout: 1}, r => {
              ended = true; if (running !== run) return;
              if (r.unsent) return finish(`No answer (${r.error})`);
              if (r.storm) return finish("No answer (the network is too busy to carry the probe)");
              const h = r.from ? {ttl: hops.length + 1, from: r.from, kind: r.ok ? "reached" : r.error} : {ttl: hops.length + 1, from: null, kind: "no answer"};
              hops.push(h); say(hopLine(h, hops.length - 1));
              if (r.ok || (r.from && r.error !== "time exceeded") || hops.length >= maxHops) finish(endLine(hops)); else probe();   // keep probing past silent hops, like real traceroute
            }); if (!ended) inflight = sh; };
            probe();
          }, () => `Route to ${ip}: stopped by Ctrl-Shift-6 after ${hops.length} hop${hops.length === 1 ? "" : "s"}; ${ip} had not been reached yet and no further probes are sent.`);
        } catch (e) { return {out: `% ${e.message}`}; }
        return {out: "", changed: "actions"};
      }
      let r; try { r = backend.run ? backend.run(s.device, {do: "traceroute", dst: ip, source, ...(iface ? {iface} : {})}) : null; } catch (e) { return {out: `% ${e.message}`}; }
      if (!r) return {out: "% traceroute is not available in this session."};
      if (r.resolved === false) return {out: `traceroute ${ip}: ${r.error}`, changed: "actions", json: r};
      if (r.error && !r.hops?.length) return {out: `Route to ${ip}:\nNo answer (${r.error})`, changed: "actions", json: r};
      const hops = r.hops || [];
      const lines = [`Route to ${ip}${r.name ? ` (${r.address}, from name server ${r.server})` : ""}:`, ...hops.map(hopLine), endLine(hops)];
      return {out: lines.join("\n"), changed: "actions", json: r};
    },
    ...iotTools(action => backend.application?.(s.device, action)),
    "tools.nslookup": (values, typed) => {
      if (typed === "open") {
        const server = backend.defaultDns?.(s.device);
        s.tool = {prompt: "> ", server};
        return {out: server ? "Default server: " + server : noServer};
      }
      const [type, name, server] = typed ? values : [undefined, ...values];
      let r; try { r = backend.run ? backend.run(s.device, {do: "nslookup", name, ...(type ? {type} : {}), ...(server ? {server} : {})}) : null; } catch (e) { return {out: `% ${e.message}`}; }
      if (!r) return {out: "% nslookup is not available in this session."};
      const record = x => x.type === "CNAME" ? `${x.name}  canonical name = ${x.value}` : x.type === "MX" ? `${x.name}  MX preference = ${x.priority}, mail exchanger = ${x.value}`
        : x.type === "NS" ? `${x.name}  nameserver = ${x.value}` : x.type === "PTR" ? `${x.name}  name = ${x.value}` : x.type === "TXT" ? `${x.name}  text = "${x.value}"` : `Name:    ${x.name}\nAddress: ${x.value}`;
      const answer = r.records && r.type ? r.records.map(record) : r.canonical ? [`Name:    ${r.canonical}`, `Address: ${r.address}`, `Aliases: ${r.name}`] : [`Name:    ${r.name}`, `Address: ${r.address}`];
      const out = r.ok ? [`Server:  ${r.server}`, ...answer] : [...(r.server ? [`Server:  ${r.server}`] : []), ...(r.records ?? []).map(record), `*** ${r.error}`];
      return {out: out.join("\n"), changed: "actions", json: r};
    },
    "tools.portscan": ([dst, ports]) => {
      let r; try { r = backend.application?.(s.device, {do: "scan", dst, ...(ports ? {ports} : {})}); } catch (e) { return {out: `% ${e.message}`}; }
      if (!r?.ok) return {out: `% ${r?.error ?? "Port scanning is unavailable in this session"}`};
      const span = list => { const out = []; for (const p of list) { const last = out.at(-1); if (last && last[1] === p - 1) last[1] = p; else out.push([p, p]); } return out.map(([a, b]) => a === b ? `${a}` : `${a}-${b}`).join(","); };
      const row = (word, list) => list.length ? [`${word.padEnd(9)}${span(list).length <= 40 ? span(list) : `${list.length} ports`}`] : [];
      const lines = [`Scan of ${r.name ? `${r.name} (${r.target})` : r.target}: ${r.scanned} port${r.scanned === 1 ? "" : "s"} tried`, ...row("open", r.open), ...row("closed", r.closed), ...row("filtered", r.filtered)];
      if (r.filtered.length && !r.open.length && !r.closed.length) lines.push("Nothing answered: a firewall or a missing route is dropping the connections.");
      else if (r.filtered.length) lines.push("Filtered ports gave no answer: something between here and the host drops those connections.");
      return {out: lines.join("\n"), changed: "actions", json: r};
    },
    "session.echo": ([text]) => ({out: text}),
    "session.move-file": ([name, to], how) => {
      const gone = how === "del" ? undefined : to;
      let found;
      if (backend.movePcFile) {
        try { found = backend.movePcFile(s.device, name, gone); }
        catch (e) { return {out: `% ${e.message}`}; }
      }
      else {
        const held = pcFiles(backend, s.device);
        found = held.has(name);
        if (found && gone !== undefined) held.set(gone, held.get(name));
        if (found && gone !== name) held.delete(name);
      }
      return found ? {out: "", changed: "spec"} : {out: `% There is no file called ${name}`};
    },
    "tools.ftp": ([dst, mode, user, password, name, more], operation) => {
      if (operation === "open") {
        const client = backend.openFtp?.(s.device, dst);
        if (!client?.ok) return {out: ftpError(client?.error)};
        s.tool = {client, step: "username", prompt: "Username: "};
        return {out: client.message + "\nTo leave, type quit or press Ctrl+C."};
      }
      const to = operation === "rename" ? more : undefined, file = operation === "rename" || more === undefined ? undefined : JSON.parse(decodeURIComponent(more));
      const r = s.tool?.client ? s.tool.client.send({operation, name, to}) : backend.application?.(s.device, {do: "ftp", dst, mode, user, password, operation, name, file, to});
      if (s.tool && r?.error === "Invalid FTP request") return {out: "% Use a file name with letters, numbers, dots, dashes or underscores."};
      if (pduMod.ftpDataFailed(r)) return {out: `% ${pduMod.FTP_DATA_FAILED}${s.tool ? " You are still signed in." : ""}`};
      if (r?.lost) { leaveTool(); return {out: ftpError(r.error)}; }
      if (!r?.ok) return {out: `% ${r?.error ? pduMod.errorWords(r.error) : "FTP is unavailable in this session"}`};
      const out = operation === "ls" ? r.names.join("\n") || "No files" : operation === "delete" ? `Deleted ${name}` : operation === "rename" ? `Renamed ${name} to ${to}` :
        operation === "get" ? (typeof r.file === "string" && r.file ? r.file : `Downloaded ${r.bytes} bytes`) : `Uploaded ${r.bytes} bytes`;
      return {out, changed: "actions", json: r};
    },
    "tools.mail-send": ([dst, from, to, subject, body]) => {
      const r = backend.application?.(s.device, {do: "mailSend", dst, from, to, subject: JSON.parse(decodeURIComponent(subject)), body: JSON.parse(decodeURIComponent(body))});
      return r?.ok ? {out: "Message sent", changed: "actions", json: r} : {out: `% ${r?.error ? pduMod.errorWords(r.error) : "Email is unavailable in this session"}`};
    },
    "tools.mail-receive": ([dst, user, password]) => {
      const r = backend.application?.(s.device, {do: "mailReceive", dst, user, password});
      const out = r?.messages?.map(message => `From: ${message.from}\nSubject: ${message.subject}\n\n${message.body}`).join("\n\n");
      return r?.ok ? {out: out || "No messages", changed: "actions", json: r} : {out: `% ${r?.error ? pduMod.errorWords(r.error) : "Email is unavailable in this session"}`};
    },
    "tools.ntp": ([address]) => {
      let r; try { r = backend.run ? backend.run(s.device, {do: "ntp", dst: address}) : null; } catch (e) { return {out: `% ${e.message}`}; }
      if (!r) return {out: "% ntp query is not available in this session."};
      const out = r.ok ? `NTP server ${r.from} answered: stratum ${r.stratum}, version ${r.version}` : `No NTP answer from ${address}: ${r.error}`;
      return {out, changed: "actions", json: r};
    },
    // ipconfig /renew and /release: the DHCP client of the first interface in DHCP mode
    "tools.browse": ([url]) => {
      const m = /^(https?:\/\/)?([A-Za-z0-9._-]+)(?::(\d{1,5}))?(\/\S*)?$/i.exec(url);
      const tls = /^https:/i.test(url), port = +(m[3] || (tls ? 443 : 80));
      if (port < 1 || port > 65535) return {out: "% A port is a number from 1 to 65535"};
      let r; try { r = backend.run ? backend.run(s.device, {do: "tcp", dst: m[2], port, http: m[4] || "/", body: true, ...(tls ? {tls: true} : {})}) : null; } catch (e) { return {out: `% ${e.message}`}; }
      if (!r) return {out: "% browse is not available in this session."};
      const why = {refused: "the connection was refused", timeout: "no answer", reset: "the connection was reset", "no route": "no route to that address"};
      return {out: r.status ? `HTTP ${r.status}${tls ? ` (certificate: ${r.certificate})` : ""}\n${r.body}` : `Could not open the page: ${why[r.error] ?? (r.error ? pduMod.errorWords(r.error) : "no web page came back")}`, changed: "actions", json: r};
    },
    ...monitoringTools(backend, () => s.device),
    ...igmpTools(backend, () => s.device),
    "tools.ipconfig": (values, what) => {
      let r; try { r = backend.run ? backend.run(s.device, {do: what === "renew" ? "dhcpRenew" : "dhcpRelease"}) : null; } catch (e) { return {out: `% ${e.message}`}; }
      if (!r) return {out: `% ipconfig /${what} is not available in this session.`};
      const out = what === "renew" ? (r.ok ? `Renewed: ${r.ip} from DHCP server ${r.server}, lease ${r.lease} s` : `Renew failed: ${r.error}`)
        : (r.ok ? `Released ${r.released} on ${r.iface} (the DHCP server at ${r.server} was told)` : `Release failed: ${r.error}`);
      return {out, changed: "actions", json: r};
    },
    "tools.dhcp-clear": ([target], table) => {
      let r; try { r = backend.run ? backend.run(s.device, {do: table === "conflict" ? "dhcpClearConflict" : "dhcpClear", ...(target === "*" ? {} : {ip: target})}) : null; } catch (e) { return {out: `% ${e.message}`}; }
      if (!r) return {out: "% Nothing to clear."};
      if (table === "conflict") return {out: r.cleared || target === "*" ? "" : `% No conflict is recorded for ${target}`, changed: "actions", json: r};
      return {out: r.cleared ? `Cleared ${r.cleared} binding${r.cleared === 1 ? "" : "s"}` : "No matching binding", changed: "actions", json: r};
    },
  };

  function respondConfirm(raw) {
    const auth = s.auth, answer = raw.trim().toLowerCase();
    if (auth.step === "save") {
      if (!["y", "yes", "n", "no"].includes(answer)) return {output: "% Please answer yes or no.", changed: null};
      auth.step = "proceed";
      if (answer[0] === "n") return {output: "", changed: null};
      const r = SESSION["session.write"]();
      return {output: r.out || "", changed: r.changed || null};
    }
    s.auth = null;
    if (answer !== "" && !["y", "yes", "confirm"].includes(answer)) return {output: auth.then === "power" ? "The power stays on." : "Reload cancelled.", changed: null};
    try {
      const r = auth.then === "power" ? switchOff() : SESSION["session.reload-now"]();
      return {output: r.out || "", changed: r.changed || null};
    } catch (e) { return {output: `% ${e.message}`, changed: null}; }
  }

  /** One more line of a banner being typed. The line holding the delimiter ends it; anything after the delimiter is ignored. */
  function respondBanner(raw) {
    const auth = s.auth, end = raw.indexOf(auth.delim);
    if (end < 0) { auth.lines.push(raw); return {output: "", changed: null}; }
    if (end > 0) auth.lines.push(raw.slice(0, end));
    s.auth = null;
    if (!auth.lines.join("")) return {output: "% The message is empty", changed: null};
    const model = backend.getConfig(s.device), next = clone(model);
    (next["openpacketrouter:management"] ||= {})[auth.key] = auth.lines.join("\n");
    const errors = backend.setConfig(s.device, next);
    if (errors.length) return {output: `% ${errors[0]}`, changed: null};
    s.configDirty = true;
    return {output: "", changed: "spec"};
  }

  function respond(raw) {
    const auth = s.auth;
    if (auth.type === "setup") {
      const answer = raw.trim().toLowerCase();
      if (answer === "no" || answer === "n") { backend.answerSetup(s.device); s.auth = null; registry.add(s); return {output: "", changed: null}; }
      if (answer === "yes" || answer === "y") return {output: "There is no guided setup here. Answer no and set the device up with commands.", changed: null};
      return {output: "% Please answer yes or no.", changed: null};
    }
    if (auth.type === "banner") return respondBanner(raw);
    if (auth.type === "ping") return respondPing(raw);
    if (auth.type === "flash-name") {
      const name = raw.trim().replace(/^flash:\/?/i, "") || (auth.load ? "" : auth.config);
      s.auth = null;
      if (!name) return {output: "Nothing was copied.", changed: null};
      const r = SESSION[auth.load ? "session.flash-load" : "session.flash-save"]([name], auth.config);
      return {output: r.out, changed: r.changed || null};
    }
    if (auth.type === "copy") {
      answerCopy(auth.copy, raw.trim());
      if (copyQuestion(auth.copy)) return {output: "", changed: null};
      s.auth = null;
      const result = finishCopy(auth.copy);
      return {output: result.out, changed: result.changed || null};
    }
    if (auth.type === "confirm") return respondConfirm(raw);
    if (auth.type === "vlan-dat") {   // two questions, as for any file a switch deletes: its name, then yes
      const answer = raw.trim().toLowerCase();
      if (auth.step === "name" && ["", "vlan.dat"].includes(answer)) { auth.step = "confirm"; return {output: "", changed: null}; }
      s.auth = null;
      if (auth.step === "name" || !["", "y", "yes", "confirm"].includes(answer)) return {output: "Nothing was deleted.", changed: null};
      try { backend.deleteVlanDat(s.device); } catch (e) { return {output: `% ${e.message}`, changed: null}; }
      return {output: "Deleted flash:vlan.dat.", changed: "spec"};
    }
    if (auth.step === "username") {
      auth.username = raw.trim();
      auth.step = "password";
      return {output: "", changed: null};
    }
    const digest = wire.credentialDigest(raw);
    let accepted = false, changed = auth.type === "console" && backend.loginWait?.(s.device) ? "actions" : null, denied = "Credentials did not match.";
    if (auth.type === "remote") {
      if (auth.limits && now() - auth.started > auth.limits.timeout * 1000) {   // ip ssh time-out on the device being signed in to
        s.auth = null;
        return {output: `% The server closed the connection: the sign-in took longer than ${auth.limits.timeout} second${auth.limits.timeout === 1 ? "" : "s"}.`, changed: null};
      }
      const opened = remoteSignIn(raw);
      if (opened.ok) return {output: opened.output, changed: "actions"};
      changed = opened.changed;
      if (opened.error === "not authorized") denied = "You are not authorized to start a command line.";
    } else if (auth.type === "enable" && auth.aaa) {
      const result = deviceCheck("enable", s.username, raw);
      accepted = result.ok;
      changed = "actions";
    } else if (auth.login === "aaa") {
      const result = deviceCheck("login", auth.username, raw);
      changed = "actions";
      if (result.ok) {
        s.auth = null;
        registry.add(s);
        signedIn(result, auth.username);
        return {output: settings().execBanner || "", changed};
      }
      if (result.reason === "not authorized") denied = "You are not authorized to start a command line.";
    } else {
      const m = settings();
      const credential = auth.type === "enable" ? m.enable : wire.lineCredential(m, m.console, auth.username);
      accepted = wire.matchesCredential(credential, digest, raw);
      if (accepted && auth.type === "console" && auth.login === "local" && m.privileges?.[auth.username] === 15) s.mode = "priv";
    }
    if (accepted) {
      s.auth = null;
      if (auth.type === "enable") s.mode = "priv";
      else { s.username = auth.username; registry.add(s); }
      return {output: auth.type === "console" ? settings().execBanner || "" : "", changed};
    }
    if (auth.type === "console") backend.loginDelayed?.(s.device);
    const attempts = auth.limits?.attempts ?? 3;   // SSH: ip ssh authentication-retries on the device being signed in to
    if (++auth.tries >= attempts) {
      s.auth = null;
      if (auth.type === "console") close();
      return {output: `% Sign-in stopped after ${["", "one", "two", "three", "four", "five"][attempts]} incorrect attempt${attempts === 1 ? "" : "s"}.`, changed};
    }
    if ((auth.login === "local" || auth.login === "aaa") && auth.protocol !== "ssh" && auth.type !== "enable") auth.step = auth.login === "aaa" ? aaaStep(auth) : "username";
    return {output: `% ${denied} Try again.`, changed};
  }

  const aaaStep = auth => auth.type === "remote" ? (auth.first ?? "username") : aaaConfig.loginPrompt(settings(), s.lineType);

  /** Send what was typed to the device being signed in to; on success the session moves there. */
  function remoteSignIn(raw) {
    const auth = s.auth, {dst, protocol, username} = auth;
    if (!/^[ -~]{0,128}$/.test(raw) || (username !== undefined && !TYPES.word.test(username))) return {ok: false, changed: null};
    // The action never holds what was typed: Telnet keeps its saved form (the packets carry the text, as real Telnet does). SSH hides what is
    // typed: a device that asks a server gets the saved form, one with local accounts only its digest.
    const salt = auth.salts && Object.hasOwn(auth.salts, username) ? auth.salts[username] : undefined;   // a scrypt account: send the hash
    const credentials = salt ? {scrypt: wire.scryptSecret(raw, salt), length: raw.length} : protocol !== "ssh" ? {sealed: wire.obscurePassword(raw)} : auth.aaa ? {sealed: wire.obscurePassword(raw), length: raw.length} : {digest: wire.credentialDigest(raw), length: raw.length};
    const result = backend.run(s.device, {do: "management", stage: "authenticate", protocol, dst, ...(username === undefined ? {} : {username}), ...credentials});
    if (!result.ok) return {ok: false, changed: "actions", error: result.error};
    s.auth = null;
    s = frame(result.device, "user", "vty", s);
    s.serverPeer = result.serverPeer ?? result.laddr;
    s.serverPeerPort = result.serverPeerPort ?? result.lport;
    s.tcp = {localAddress: result.laddr, localPort: result.lport, remoteAddress: dst, remotePort: protocol === "ssh" ? 22 : 23};
    backend.initClock?.(s.device, settings().clock);
    registry.add(s);
    signedIn(result, username);
    return {ok: true, output: [`Connected to ${s.device}.`, banners(settings())].filter(Boolean).join("\n")};
  }

  /** Run one line. After it, anything the backend did on its own (rebuilt the simulated network) is added to the output as a note. */
  /** After an `interface` line the device refuses, the lines written under it must not reach the interface chosen before (a pasted
   *  older configuration), so that leaves for global configuration. A mistyped or incomplete line, or a port the device does not have,
   *  keeps the mode, as on a real device. */
  function execHeader(input) {
    const [word = "", name] = String(input ?? "").trim().toLowerCase().split(/\s+/);
    const header = CONFIG_MODES.has(s.mode) && !s.tool && !s.auth && !running && name !== undefined && word.length > 1 && "interface".startsWith(word);
    const result = execLine(input);
    if (header && /^% (?!Incomplete|Ambiguous|No interface )/.test(result.output || "") && CONFIG_MODES.has(s.mode)) { s.mode = "config"; clearSelection(); }
    return result;
  }

  /** Run one line. `signInFailed` is set when the line tried to open FTP and did not get a prompt for it, or `telnet` or `ssh` did not
   *  connect, or a sign-in went wrong: it is the number of lines typed for that sign-in that may still follow, which a console must not run
   *  as commands (a pasted password among them). */
  function exec(input) {
    const login = interruptedLogin || s.tool?.step;
    const atPrompt = !!s.tool && !s.tool.step && /\s/.test(String(input ?? "").trim());   // `ftp HOST` typed at ftp> or nslookup's > opens nothing
    const tried = !s.auth && !running && (!s.tool || atPrompt) &&
      ftpAttempt(input ?? "", {configuring: !s.tool && CONFIG_MODES.has(s.mode), own: cmdsFor(s.tool ? "priv" : s.mode)});
    const remote = !s.auth && !running && !s.tool && remoteAttempt(input ?? "", {configuring: CONFIG_MODES.has(s.mode), own: cmdsFor(s.mode)});
    const from = s, signingIn = s.auth?.type === "remote" && !running ? s.auth : null;
    leftLogin = signInRefused = false;
    if (login) sync();
    if (interruptedLogin) {
      interruptedLogin = null;
      return {output: "% The device restarted. FTP sign-in ended.", changed: null, signInFailed: login === "username" ? 1 : 0};
    }
    const result = execHeader(input), notes = backend.notes?.() || [];
    if (tried && (atPrompt || !s.tool) || signInRefused) result.signInFailed = 2;
    else if (login && !s.tool && !leftLogin) result.signInFailed = login === "username" ? 1 : 0;
    else if (remote && s === from && !s.auth) Object.assign(result, {signInFailed: remote === "ssh" ? 1 : 2, notConnected: true});   // ssh asks for the password alone
    else if (signingIn && s === from && signingIn.tries > 0 && /^% /.test(result.output)) result.signInFailed = 0;
    if (notes.length) result.output = [result.output, ...notes.map(n => `Note: ${n}`)].filter(Boolean).join("\n");
    return result;
  }

  function execLine(input) {
    const expired = expire();
    if (expired) return {output: expired, changed: null};
    if (closed) return {output: "% Session closed.", changed: null};
    if (running) return {output: "", changed: null, busy: true};   // a ping or traceroute is running: like a real router's console, the line is not taken (nothing is run, echoed or put in the history)
    const raw = String(input ?? "");
    // a long dash pasted from a document, in the commands where students meet it
    let text = raw.trim();
    if (/^(int\w*\s+r\w*|ping|tracert|arp|ipconfig|ipv6config|netstat)\b/i.test(text)) text = text.replace(/[\u2013\u2014]/g, "-");
    s.lastInput = now();
    sync();
    if (s.tool) {
      const r = toolLine(raw);
      return {output: r.out ?? "", changed: r.changed ?? null};
    }
    // The switch is on the case: it works whatever the console is showing.
    const toggle = atConsole() && /^power\s+(on|off)$/i.exec(text)?.[1].toLowerCase();
    if (toggle && (s.auth || backend.stopped?.(s.device))) {
      try {
        const r = toggle === "on" ? switchOn() : backend.stopped(s.device) === "off" ? {out: "The power is already off."} : (s.auth = null, SESSION["session.power-off"]());
        return {output: r.out, changed: r.changed || null};
      } catch (e) { return {output: `% ${e.message}`, changed: null}; }
    }
    if (atConsole() && backend.bootState) {
      const state = backend.bootState(s.device);
      if (/^break$/i.test(text) && backend.boxed?.(s.device)) return {output: "% A home router has no boot monitor: its start cannot be interrupted.", changed: null};
      if (/^break$/i.test(text) && state.interruptible && backend.interrupt(s.device)) {
        sync();
        return {output: "The start was interrupted. Type ? to see the boot monitor's commands.", changed: "reload"};
      }
      if (text) state.interruptible = false;
      if (s.auth?.type === "setup" && !state.setup) s.auth = null;
    }
    if (inMonitor()) {
      if (!atConsole()) return {output: `% ${s.device} is in the boot monitor: use its console.`, changed: null};
      if (!text) return {output: "", changed: null};
      s.monitorCount++;
      try {
        const r = monitorExec(backend, s.device, text);
        if (r.started) { sync(); r.output = startingText(); }
        return {output: r.output, changed: r.changed};
      } catch (e) { return {output: `% ${e.message}`, changed: null}; }
    }
    if (backend.stopped?.(s.device) === "off") return {output: `% ${s.device} is turned off.${atConsole() ? " Type power on to start it." : ""}`, changed: null};
    if (console && backend.unpowered?.(s.device)) return {output: `% ${s.device} has no power.`, changed: null};
    if (s.auth) {
      try { return respond(raw); } catch (e) { return {output: `% ${e.message}`, changed: null}; }
    }
    if (!text || text.startsWith("!")) return {output: "", changed: null};
    const gone = CONFIG_MODES.has(s.mode) && removedPort();
    if (gone) {
      s.mode = "config"; clearSelection();
      if (!/^(exit|end)$/i.test(text)) return {output: `% ${gone} is no longer on ${s.device}: its module was removed. Choose another interface.`, changed: null};
      if (/^exit$/i.test(text)) return {output: "", changed: null};
    }
    const tail = CONFIG_MODES.has(s.mode) && text.match(/^(\S+)\s+(\S+)\s+([\s\S]+)$/);
    const prefix = tail && walk(cmdsFor("config"), tail.slice(1, 3), ctx());
    const isTail = prefix?.live?.some(({c}) => c.tokens[2]?.type?.tail);
    const rawWords = text.split(/\s+/);
    const literalPipe = rawWords.at(-1) === "|" && rawWords.length >= 2 &&
      walk(cmdsFor(s.mode), rawWords, ctx()).live?.some(({c}) => c.tokens.length === rawWords.length && c.tokens.at(-1).type?.allowKeywordAtEnd);
    const quotedWireless = CONFIG_MODES.has(s.mode) && /^(?:wl\w*|wi\w*)\s/i.test(text) && text.includes('"');
    const wirelessWords = quotedWireless && text.match(/"(?:[^"\\]|\\.)*"|\S+/g);
    if (["host", "server"].includes(kind()) && !s.auth && ["user", "priv"].includes(s.mode)) text = pcLine(text);
    // `command > NAME` on a PC keeps what it prints in a file
    const redirect = ["host", "server"].includes(kind()) && !s.auth && /^([^>]*[^>\s])\s*>\s*([A-Za-z0-9._-]+)$/.exec(text);
    if (redirect) {
      const r = execLine(redirect[1]);
      if (!r.output || /(^|\n)\s*(\^\n)?% /.test(r.output)) return r;
      if (backend.writePcFile) {
        try { backend.writePcFile(s.device, redirect[2], r.output); }
        catch (e) { return {output: `% ${e.message}`, changed: r.changed}; }
        return {output: "", changed: "spec"};
      }
      pcFiles(backend, s.device).set(redirect[2], r.output);
      return {output: "", changed: r.changed};
    }
    else if (["host", "server"].includes(kind()) && !s.auth && /^echo\s[^>]*>/i.test(text))
      return {output: "% A file name has letters, numbers, dots, dashes or underscores, and no spaces: echo TEXT > NAME", changed: null};
    let [cmdText, ...pipes] = isTail || literalPipe || quotedWireless ? [text] : splitPipes(text);
    // A literal tail (classic: access-list remark TEXT) keeps spaces and punctuation, including pipe characters.
    const words0 = cmdText.trim().split(/\s+/);
    const literalIn = m => CONFIG_MODES.has(s.mode) && !isTail && walk(cmdsFor(m), words0, ctx()).live?.find(({c}) => c.tokens.at(-1)?.type?.literal);
    const literal = literalIn(s.mode) || (s.mode !== "config" && literalIn("config"));
    const rawTail = literal && [...text.matchAll(/\S+/g)][literal.c.tokens.length - 1];
    if (rawTail) { cmdText = text; pipes = []; }
    const wordsOf = isTail ? tail.slice(1) : wirelessWords || cmdText.trim().split(/\s+/);
    const sp = split(wordsOf), mode = sp.mode, words = joinName(joinRange(sp.words));
    const offset = wordsOf.length - sp.words.length;
    if (configurationFile && !CONFIG_MODES.has(mode)) return {output: "% Use configuration commands only", changed: null};
    if (!words.length) return {output: "% Incomplete command", changed: null};
    let use = mode, r = walk(cmdsFor(mode), words, ctx(), true);
    // Teaching model: try global config when the current submode cannot execute the line.
    if (canFallback(mode) && r.error !== "ambiguous" && !r.live?.some(x => isComplete(x, words))) {
      const global = walk(cmdsFor("config"), words, ctx());
      if (global.live?.some(x => isComplete(x, words)) ||
          (r.error === "unknown" && (global.error !== "unknown" || global.at > r.at))) {
        r = global;
        use = "config";
      }
    }
    const full = r.live?.filter(x => isComplete(x, words)) || [];
    const credential = /^(management\.credential(?:$|:)|(?:aaa|dot1x)\.key(?:$|:)|application\.account:|tools\.ftp:(?!open$)|tools\.mail-receive$)/.test(full[0]?.c.handler ?? "");
    if (!configurationFile && text.endsWith("?") && !filterPatternStarted(text.slice(0, -1)) && !credential && !(isTail && full.length) && (!rawTail || /\s\?$/.test(text))) return {output: help(text), changed: null};
    const unkept = credential || /^startup-config\s/i.test(text) || !full.length && mayHoldFtpPassword(text);
    if (!unkept) { s.history.push(text); trimHistory(); }
    if (offset && full.length && ["session.configure", "session.exit", "session.disable"].includes(full[0].c.handler))
      return {output: "% Use a configuration-mode command to change modes", changed: null};
    if (r.error) {
      if (!offset && r.error === "unknown" && r.at === 0 && words.length === 1 &&
          (mode === "user" || mode === "priv") && !settings().noDomainLookup && /^[a-z0-9][a-z0-9.-]*$/i.test(words[0])) {
        // A word that is not a command might be a host name: ask the name server for real (a DNS query on the wire), or say that there is none to ask.
        const domain = settings().domainName;
        const host = domain && !words[0].includes(".") ? `${words[0]}.${domain}` : words[0];
        let look = null; try { look = backend.run ? backend.run(s.device, {do: "nslookup", name: host}) : null; } catch { look = {ok: false, error: "this device has no IP stack to ask a name server with"}; }
        const head = invalid(raw, 0, 'Unknown command "' + words[0] + '".');
        return {output: !look ? head : look.ok ? `${head} It is a host name (${host} = ${look.address}, name server ${look.server}), but this CLI does not open sessions to hosts by name: try ping ${words[0]}`
          : `${head} Looked up as a host name ${host}: ${look.error}`, changed: look ? "actions" : null};
      }
      // PCs and servers are set up in configuration mode too, which their labs' readers may not expect.
      const needsConfig = !offset && mode === "priv" && ["host", "server"].includes(kind()) && walk(cmdsFor("config"), words, ctx()).live?.some(x => isComplete(x, words));
      return {output: errorText(r, words, raw, offset, cmdsFor(use)) + (needsConfig ? "\n% This is a configuration command: type configure terminal first" : ""), changed: null};
    }
    if (!full.length) return {output: "% Incomplete command (type ? to see what comes next)", changed: null};
    const {c, values} = full[0];
    if (configurationFile && ["startup.snapshot", "session.end"].includes(c.handler))
      return {output: "% Use configuration commands only", changed: null};
    if (rawTail && c === literal.c) values[values.length - 1] = text.slice(rawTail.index);
    const tool = c.handler.startsWith("tools.");
    if (pipes.length && !c.handler.startsWith("show.") && !tool)
      return {output: "% Only show commands and diagnostic tools accept filters", changed: null};
    let res, filters;
    try {
      filters = parsePipes(pipes);
      canStream = !pipes.length;
      res = run(c, values, use);
    } catch (e) { return {output: "% " + e.message, changed: null}; } finally { canStream = false; }
    if (res.badWord) {   // the ^ marker goes under the word the handler refused
      const token = [...raw.matchAll(/\S+/g)].find(t => t[0].toLowerCase() === res.badWord.toLowerCase());
      res = {...res, out: " ".repeat(prompt().length + (token?.index ?? raw.length)) + "^\n" + res.out};
    }
    // ping and traceroute take the same pipes as show commands: their text and their JSON result.
    const changedByTool = tool ? res.changed : null;
    if (changedByTool && pipes.length) res = {kind: "show", text: res.out, json: res.json};
    if (res.kind !== "show") return {output: res.out || "", changed: res.changed || null, ...(res.json ? {json: res.json} : {})};
    const {text: out, json} = res;
    return {output: filters.reduce((output, filter) => filterOutput(output, json, filter), out), changed: changedByTool, json};
  }

  function suggestedCommands(mode) {
    const cmds = cmdsFor(mode);
    if (mode === "config-if" && kind() === "switch" && trunkError()) return cmds.filter(c => c.handler !== "course.trunk");
    return mode === "config-acl" && isStandardList(services(backend.getConfig(s.device)).acl, s.acl)
      ? cmds.filter(c => !c.tokens.some(t => t.arg === "MATCH" && t.type === typeOf("acl-match"))) : cmds;
  }
  function help(text) {
    if (closed || s.auth || s.tool) return "";
    if (inMonitor()) return atConsole() ? monitorHelp(backend.kind(s.device)) : "";
    const body = String(text).replace(/\?$/, ""), trailing = !body.trim() || /\s$/.test(body);
    if (splitPipes(body).length > 1) return PIPE_HELP.map(([name, description]) => "  " + name.padEnd(10) + description).join("\n");
    const all = body.trim() ? body.trim().split(/\s+/) : [];
    const sp = split(all), mode = sp.mode, words = joinName(joinRange(sp.words));
    const cmds = suggestedCommands(mode);
    if (trailing && loopbackWord(words.slice(0, -1), words.at(-1))) return "  <0-2147483647>  Loopback number";
    if (trailing) {
      let r = nextChoices(table, mode, cmds, words, ctx());
      if (r.error === "unknown" && canFallback(mode)) r = nextChoices(table, "config", cmdsFor("config"), words, ctx());
      if (r.error) return r.error === "ambiguous" ? ambiguous(r, words) : "% Nothing matches that";
      if (!r.choices.length) return "% Nothing matches that";
      if (loopbackWord(words, "loopback")) r.choices.unshift({word: "loopback", help: "A virtual interface that is always up"});
      const w = Math.max(...r.choices.map(x => x.word.length)) + 2;
      return r.choices.map(x => `  ${x.word.padEnd(w)}${x.help}`.trimEnd()).join("\n");
    }
    const opts = completeWord(mode, words.slice(0, -1), words.at(-1));
    return opts.length ? opts.join("  ") : "% Nothing matches that";
  }

  const canFallback = mode => mode !== "config" && CONFIG_MODES.has(mode);
  /** "interface loopback N" is one interface name typed as two words, so `?` and Tab have to be told about the first. */
  function loopbackWord(words, partial) {
    const at = words[0] === "no" ? 1 : 0;
    if (words.length !== at + 1 || !abbrOf(words[at], "interface", 3) || !partial || !"loopback".startsWith(partial.toLowerCase())) return false;
    if (!CONFIG_MODES.has(s.mode)) return false;
    const device = kind();
    return device === "router" || device === "switch" && !models.isLayer2({kind: device, model: services(backend.getConfig(s.device)).hardware?.model});
  }
  function completeWord(mode, words, partial) {
    let opts = completions(suggestedCommands(mode), words, partial, ctx());
    if (!opts.length && canFallback(mode)) opts = completions(cmdsFor("config"), words, partial, ctx());
    return loopbackWord(words, partial) ? [...opts, "loopback"].sort() : opts;
  }

  function complete(line) {
    if (closed || s.auth || s.tool || inMonitor()) return {line, options: []};
    const m = /^(.*?)(\S*)$/.exec(String(line)); const head = m[1], word = m[2];
    if (!word) return {line, options: []};
    const all = head.trim() ? head.trim().split(/\s+/) : [];
    const {mode, words} = split([...all, word]);
    const opts = completeWord(mode, words.slice(0, -1), word);
    if (opts.length === 1) return {line: head + opts[0] + " ", options: opts};
    let common = opts[0] || word;
    for (const o of opts) while (!o.toLowerCase().startsWith(common.toLowerCase())) common = common.slice(0, -1);
    return {line: head + (common.length > word.length ? common : word), options: opts};
  }

  const prompt = () => (sync(), closed || backend.stopped?.(s.device) === "off") ? "" : s.tool ? s.tool.prompt : inMonitor() ? (atConsole() ? monitorPrompt(backend.kind(s.device), s.monitorCount) : "") : s.auth?.type === "setup" && backend.bootState(s.device).setup ? "Run the guided first-time setup? [yes/no]: " : s.auth && s.auth.type !== "setup" ? (s.auth.type === "ping" ? PING_STEPS[s.auth.step].ask : s.auth.type === "flash-name" ? (s.auth.load ? "Source file in flash: " : `Destination file name [${s.auth.config}]: `) : s.auth.type === "copy" ? copyQuestion(s.auth.copy) : s.auth.type === "confirm" ? (s.auth.step === "save" ? "Save? [yes/no]: " : s.auth.then === "power" ? "Turn the power off? [confirm]" : "Proceed with reload? [confirm]") : s.auth.type === "banner" ? "" : s.auth.type === "vlan-dat" ? (s.auth.step === "name" ? "Delete filename [vlan.dat]? " : "Delete flash:vlan.dat? [confirm]") : s.auth.step === "username" ? "Username: " : "Password: ") : hostname(backend.getConfig(s.device)) + (s.range && s.mode === "config-if" ? "(config-if-range)#" : PROMPTS[s.mode]);
  /** Is this line a whole command where the session now is? */
  function recognizes(line) {
    if (s.auth || s.tool || running) return false;
    if (/^\s*!(\s|$)|(^|\s)\?\s*$|^\s*banner\s/i.test(line)) return true;   // a comment, a question for help, and a banner's free text
    line = line.replace(/(\s)[\u2013\u2014](?=\w)/g, "$1-");   // a dash that a word processor made longer
    const text = ["host", "server"].includes(kind()) && !CONFIG_MODES.has(s.mode) ? pcLine(line.trim()) : line.trim();
    const {mode, words: found} = split(splitPipes(text)[0].trim().split(/\s+/)), words = joinName(joinRange(found));
    return !!words[0] && [mode, ...(canFallback(mode) ? ["config"] : [])].some(m => walk(cmdsFor(m), words, ctx(), true).live?.some(x => isComplete(x, words)));
  }
  return {
    exec, recognizes, help, complete, prompt, close, expire, greeting, endConfig, onMessage, abort, onIdle,
    get busy() { return !!running; },
    get mode() { return s.mode; }, get device() { return s.device; }, get rootDevice() { return root.device; }, get closed() { return closed; },
    get ftpLogin() { return !!s.tool?.step; },
    /** Is the console at ftp's or nslookup's prompt (or did a restart just take one away, with its line not yet typed)? */
    get atClientPrompt() { return !!interruptedLogin || !!s.tool; },
    /** Back to the computer's ordinary prompt from configuration, a question left open or a remote session: a Command Prompt line starts there.
     *  Returns what to say about sessions it ended. The console's own sign-in stays. */
    toUserPrompt() {
      const said = [];
      while (!closed && s.parent) { leaveTool(); s.auth = null; said.push(disconnect()); }
      if (s.auth && !["console", "setup"].includes(s.auth.type)) s.auth = null;
      if (!s.tool && endConfig()) s.mode = "user";
      return said.join("\n");
    },
    get toolActive() { return !!s.tool; }, get authenticating() { return !!interruptedLogin || !!s.auth || !!s.tool; }, get hiddenInput() { return !!interruptedLogin || s.tool?.step === "password" || s.auth?.step === "password"; },
    get idleRemaining() { return closed ? Infinity : idleAt(s) - now(); },
    get loggingSynchronous() { return !closed && !!line()?.loggingSynchronous; },
    get history() { return s.history; }, get terminal() { return {...s.terminal}; },
    get selection() { return {iface: s.iface ?? null, range: s.range ?? null, pool: s.pool ?? null, vlan: s.vlan ?? null, router: s.router ?? null}; },
  };
}
