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

import {compile, available, walk, nextChoices, completions} from "./parser.js";
import {HANDLERS} from "./handlers.js";
import {SHOWS} from "./show.js";
import {DEFINITIONS} from "../commands/index.js";
import {clone} from "./model.js";
import {management} from "./management.js";
import {management as wire} from "./engine-modules.js";
import {TYPES, parseRange} from "./types.js";
import {models} from "./engine-modules.js";

/** `interface range fa0/1 - 12` and `interface range g0/1 - 2, fa0/5`: the ranges are typed with spaces, so join everything after "range" into one word. */
const abbrOf = (w, full, min) => w.length >= min && full.startsWith(w.toLowerCase());
const joinRange = words => words.length > 3 && abbrOf(words[0], "interface", 2) && abbrOf(words[1], "range", 1) ? [words[0], words[1], words.slice(2).join("")] : words;

export const PROMPTS = {user: ">", priv: "#", config: "(config)#", "config-if": "(config-if)#", "config-router": "(config-router)#", "config-ospf": "(config-router)#", "config-ripng": "(config-router)#",
  "config-vlan": "(config-vlan)#", "config-dhcp": "(config-dhcp)#", "config-acl": "(config-acl)#", "config-line": "(config-line)#"};
const CONFIG_MODES = new Set(["config", "config-if", "config-router", "config-ospf", "config-ripng", "config-vlan", "config-dhcp", "config-acl", "config-line"]);

const compiled = new WeakMap();
const tableFor = defs => { if (!compiled.has(defs)) compiled.set(defs, compile(defs)); return compiled.get(defs); };

const registries = new WeakMap();

export function createSession(backend, device, {definitions = DEFINITIONS, mode = "user", authenticate = mode === "user"} = {}) {
  const table = tableFor(definitions), now = backend.now || Date.now;
  if (!registries.has(backend)) registries.set(backend, new Set());
  const registry = registries.get(backend);
  const frame = (name, mode, line, parent = null) => ({
    device: name, mode, lineType: line, parent, history: [], lastInput: now(), auth: null, invalidate,
  });
  const root = frame(device, mode, "console");
  let s = root, closed = false;
  const settings = () => management(backend.getConfig(s.device));
  const initialSettings = settings();
  const greeting = initialSettings.banner || "";
  backend.clock?.(device, initialSettings.clock);
  const line = () => settings()[s.lineType];
  const clearSelection = () => { s.iface = s.range = s.pool = s.vlan = s.router = s.acl = s.line = null; };
  const close = () => {
    for (let current = s; current; current = current.parent) registry.delete(current);
    closed = true;
  };
  function invalidate(entry) {
    if (entry === root) { close(); return; }
    for (; s && s !== entry.parent; s = s.parent) registry.delete(s);
    s.lastInput = now();
  }
  const disconnect = () => {
    if (!s.parent) { close(); return "Session closed."; }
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
    const cfg = line();
    s.auth = null;
    if (enforce && (cfg?.login === "local" || (cfg?.login === "password" && cfg.password))) {
      s.auth = {type: "console", login: cfg.login, step: cfg.login === "local" ? "username" : "password", tries: 0};
    } else registry.add(s);
  };
  startConsole(authenticate);
  function renamed(old, name) {
    for (const current of registry) if (current.device === old) current.device = name;
    s.device = name;
  }
  const sessionView = {
    history: () => [...s.history],
    users: name => [...registry].filter(entry => entry.device === name && now() < idleAt(entry)).map(entry => ({
      line: entry.lineType, username: entry.username ?? null,
    })),
  };
  const kind = () => backend.kind(s.device);
  const ctx = () => ({ports: () => backend.ports(s.device), canCreatePorts: backend.canCreatePorts ? backend.canCreatePorts(s.device) : false});

  /** "do …" in a configuration mode runs a privileged command. */
  const split = words => CONFIG_MODES.has(s.mode) && words.length && words[0].toLowerCase() === "do" ? {mode: "priv", words: words.slice(1)} : {mode: s.mode, words};
  const cmdsFor = m => available(table, m, kind());
  const errorText = (r, words, text, cmds) => {
    if (r.error === "ambiguous") return `% Ambiguous: "${words[r.at]}" could be ${r.options.join(", ")}`;
    const before = walk(cmds, words.slice(0, r.at), ctx());
    const ports = backend.ports(s.device);
    if (!before.error && before.live.some(x => x.c.tokens[r.at]?.type === TYPES.ifname))
      return `% No interface ${words[r.at]} on ${s.device} (it has ${ports.length > 12 ? `${ports.length} ports, ${ports[0]} to ${ports[ports.length - 1]}` : ports.join(", ") || "none"})`;
    if (!before.error && before.live.some(x => x.c.tokens[r.at]?.type === TYPES.ifrange))
      return `% Not a range of interfaces on ${s.device}: ${parseRange(words[r.at], ctx()).error}`;
    const col = text.indexOf(words[r.at], words.slice(0, r.at).join(" ").length);
    return `${" ".repeat(prompt().length + Math.max(0, col))}^\n% Unknown word at '^'`;
  };

  function run(c, values, m) {
    const cut = c.handler.indexOf(":"), name = cut < 0 ? c.handler : c.handler.slice(0, cut), param = cut < 0 ? undefined : c.handler.slice(cut + 1);
    if (name.startsWith("show.")) {
      const model = backend.getConfig(s.device);
      return {kind: "show", ...SHOWS[name]({model, session: sessionView, kind: kind(), device: s.device, backend, ports: () => backend.ports(s.device), state: () => backend.state(s.device) || {}}, values, param)};
    }
    if (name.startsWith("session.") || name.startsWith("tools.")) return SESSION[name](values, param, m);
    const h = HANDLERS[name];
    if (!h) return {out: `% No handler ${name} (a bug in the command definitions)`};
    const before = backend.getConfig(s.device), model = clone(before);
    const sel = {iface: s.iface, range: s.range, pool: s.pool, vlan: s.vlan, router: s.router, acl: s.acl, line: s.line};
    // In `interface range`, every interface command runs once per port, on the same copy of the model: all of them or none.
    const each = m === "config-if" && s.range ? s.range : [null];
    for (const port of each) {
      if (port) sel.iface = port;
      try { h({model, s: sel, kind: kind()}, values, param); } catch (e) { return {out: `% ${port ? port + ": " : ""}${e.message}`}; }
    }
    if (each[0]) sel.iface = s.iface;
    let changed = null;
    if (JSON.stringify(model) !== JSON.stringify(before)) {
      const errs = backend.setConfig(s.device, model);
      if (errs.length) return {out: errs.map(e => `% ${e}`).join("\n")};
      changed = "spec";
      if (model.system.config.hostname !== s.device) renamed(s.device, model.system.config.hostname);
    }
    if (name === "management.clock") backend.resetClock?.(s.device);
    Object.assign(s, sel);
    if (c.enter) s.mode = c.enter;
    return {changed};
  }

  const SESSION = {
    "session.enable": () => {
      const credential = settings().enable;
      if (!credential) { s.mode = "priv"; return {}; }
      s.auth = {type: "enable", step: "password", tries: 0};
      return {};
    },
    "session.disable": () => { s.mode = "user"; return {}; },
    "session.configure": () => { s.mode = "config"; return {out: "Configuring from the terminal. Type end or press Ctrl-Z to finish."}; },
    "session.exit": () => {
      if (s.mode === "user" || s.mode === "priv") return {out: disconnect()};
      if (s.mode === "config") s.mode = "priv"; else { s.mode = "config"; clearSelection(); }
      return {};
    },
    "session.end": () => { s.mode = "priv"; clearSelection(); return {}; },
    "session.write": () => {
      if (backend.saveStartup) {
        backend.saveStartup(s.device);
        return {out: "Configuration saved.", changed: "spec"};
      }
      if (!backend.save) return {out: "% There is no startup store on this backend."};
      return {out: backend.save() === false ? "% Saving failed." : "Configuration saved."};
    },
    "session.load-startup": () => {
      if (!backend.loadStartup) return {out: "% There is no startup store on this backend."};
      const old = s.device, name = backend.loadStartup(old);
      if (name === false) return {out: "No startup configuration is saved."};
      if (name !== old) renamed(old, name);
      return {out: "Running configuration replaced by the saved one.", changed: "spec"};
    },
    "session.erase-startup": () => {
      backend.eraseStartup(s.device);
      return {out: "Startup configuration erased.", changed: "spec"};
    },
    "session.reload": () => {
      const old = s.device;
      const name = backend.reload(old);
      if (old !== name) renamed(old, name);
      const rebooting = s;
      for (const entry of [...registry]) if (entry !== rebooting && entry.device === name && entry.invalidate !== invalidate && registry.has(entry))
        entry.invalidate(entry);
      if (s.parent) return {out: `Reloaded ${name}. ${disconnect()}`, changed: "reload"};
      s.mode = "user"; s.lastInput = now(); s.username = null; s.history.length = 0; registry.delete(s); clearSelection();
      startConsole(true);
      return {out: [`Reloaded ${name}.`, settings().banner].filter(Boolean).join("\n"), changed: "reload"};
    },
    "session.remote": (values, protocol) => {
      const [username, dst] = protocol === "ssh" ? values : [undefined, values[0]];
      const result = backend.run(s.device, {do: "management", stage: "probe", protocol, dst});
      if (!result.ok) return {out: `% ${protocol.toUpperCase()} connection failed: ${result.error}.`, changed: "actions"};
      const step = protocol === "telnet" && result.login === "local" ? "username" : "password";
      s.auth = {type: "remote", protocol, dst, step, username, tries: 0, login: result.login};
      return {changed: "actions"};
    },
    "session.wait": ([seconds]) => {
      if (!backend.advance) return {out: "% This backend does not own the clock: use its own controls."};
      const t = backend.advance(seconds);
      return {out: `Simulated time is now ${(+t).toFixed(1)} s.`, changed: "actions"};
    },
    "session.clear": (values, what) => {
      if (!backend.clear) return {out: "% This backend keeps no live tables to clear."};
      const n = backend.clear(s.device, what);
      if (what === "nat-statistics") return {out: "Cleared NAT statistics.", changed: "actions"};
      const words = {nat: ["NAT translation", "NAT translations"], arp: ["neighbor entry", "neighbor entries"], mac: ["MAC address entry", "MAC address entries"], counters: ["counter", "counters"]}[what];
      return {out: `Cleared ${n} ${words[n === 1 ? 0 : 1]}.`, changed: "actions"};
    },
    "tools.ping": ([ip, options = ""]) => {
      const opt = {repeat: 1}, seen = new Set(), w = options.split(/\s+/).filter(Boolean);
      for (let k = 0; k < w.length; k += 2) {
        const key = ["repeat", "size", "source"].find(x => x.startsWith(w[k].toLowerCase())), val = w[k + 1];
        if (!key) return {out: `% Unknown ping option "${w[k]}": use repeat COUNT, size BYTES, source ADDRESS|INTERFACE`};
        if (val === undefined) return {out: `% ${key} needs a value`};
        if (seen.has(key)) return {out: `% ${key} was given twice`};
        seen.add(key);
        if (key === "source") opt.source = val;
        else {
          const n = /^\d+$/.test(val) ? +val : NaN, [lo, hi] = key === "repeat" ? [1, 100] : [1, 1472];
          if (!(n >= lo && n <= hi)) return {out: `% ${key} is a whole number from ${lo} to ${hi}`};
          opt[key] = n;
        }
      }
      if (opt.source !== undefined) {   // an interface name stands for its address
        if (ip.includes(":")) return {out: "% source is for IPv4 pings"};
        if (!/^\d+\.\d+\.\d+\.\d+$/.test(opt.source)) {
          const name = models.resolvePortName(backend.ports(s.device), opt.source), live = (backend.state(s.device).interfaces || []).find(i => i.name === name);
          if (!name) return {out: `% ${opt.source} is neither an IPv4 address nor an interface of ${s.device}`};
          if (!live?.address) return {out: `% ${name} has no IPv4 address to send from`};
          opt.source = live.address.split("/")[0];
        }
      }
      const results = [];
      for (let k = 0; k < opt.repeat; k++) {
        let r; try { r = backend.run ? backend.run(s.device, {do: "ping", dst: ip, ...(opt.size !== undefined ? {size: opt.size} : {}), ...(opt.source !== undefined ? {source: opt.source} : {})}) : null; } catch (e) { return {out: `% ${e.message}`}; }
        if (!r) return {out: "% This backend cannot run ping"};
        if (r.error && !r.from && /is not an address of/.test(r.error)) return {out: `% ${r.error}`};
        // a host name is asked of the name server first (a real DNS query); a lookup that fails says why and ends the command
        if (r.resolved === false) return {out: `ping ${ip}: ${r.error}`, changed: "actions", json: r};
        results.push(r);
      }
      const named = results[0].name ? `${results[0].name} is ${results[0].address} (name server ${results[0].server} answered)\n` : "";
      const line = r => r.ok ? `Reply from ${r.from}: time ${r.rtt_ms} ms` : r.from ? `${r.from} says: ${r.error}` : `No answer (${r.error})`;
      const answered = results.filter(r => r.ok).length;
      const text = `${named}${results.map(line).join("\n")}\nping ${ip}: ${results.length} sent, ${answered} answered`;
      return {out: text, changed: "actions", json: results.length === 1 ? results[0] : {ok: answered === results.length, sent: results.length, answered, results}};
    },
    "tools.traceroute": ([ip]) => {
      let r; try { r = backend.run ? backend.run(s.device, {do: "traceroute", dst: ip}) : null; } catch (e) { return {out: `% ${e.message}`}; }
      if (!r) return {out: "% This backend cannot run traceroute"};
      if (r.resolved === false) return {out: `traceroute ${ip}: ${r.error}`, changed: "actions", json: r};
      // a hop is a router that answered "time exceeded" (a normal hop), the destination, or something that refused or could not forward: say which
      const note = h => h.kind === "time exceeded" ? "" : h.kind === "reached" ? "  (destination reached)" : h.kind === "no answer" ? "  (no answer)" : `  (stopped here: ${h.kind})`;
      const last = (r.hops || []).at(-1);
      const lines = [`Route to ${ip}${r.name ? ` (${r.address}, from name server ${r.server})` : ""}:`, ...(r.hops || []).map((h, i) => `${String(i + 1).padStart(3)}  ${h.from ?? "*"}${note(h)}`),
        r.reached ? `Destination ${ip} reached.` : `Destination ${ip} was not reached${last?.from && !["time exceeded", "no answer"].includes(last.kind) ? `: ${last.from} said ${last.kind}` : ""}.`];
      return {out: lines.join("\n"), changed: "actions", json: r};
    },
    "tools.nslookup": ([name, server]) => {
      let r; try { r = backend.run ? backend.run(s.device, {do: "nslookup", name, ...(server ? {server} : {})}) : null; } catch (e) { return {out: `% ${e.message}`}; }
      if (!r) return {out: "% This backend cannot run nslookup"};
      const out = r.ok ? [`Server:  ${r.server}`, `Name:    ${r.name}`, `Address: ${r.address}`] : [...(r.server ? [`Server:  ${r.server}`] : []), `*** ${r.error}`];
      return {out: out.join("\n"), changed: "actions", json: r};
    },
    // ipconfig /renew and /release: the DHCP client of the first interface in DHCP mode
    "tools.ipconfig": (values, what) => {
      let r; try { r = backend.run ? backend.run(s.device, {do: what === "renew" ? "dhcpRenew" : "dhcpRelease"}) : null; } catch (e) { return {out: `% ${e.message}`}; }
      if (!r) return {out: "% This backend cannot run DHCP"};
      const out = what === "renew" ? (r.ok ? `Renewed: ${r.ip} from DHCP server ${r.server}, lease ${r.lease} s` : `Renew failed: ${r.error}`)
        : (r.ok ? `Released ${r.released} on ${r.iface} (the DHCP server at ${r.server} was told)` : `Release failed: ${r.error}`);
      return {out, changed: "actions", json: r};
    },
    "tools.dhcp-clear": ([target]) => {
      let r; try { r = backend.run ? backend.run(s.device, {do: "dhcpClear", ...(target === "*" ? {} : {ip: target})}) : null; } catch (e) { return {out: `% ${e.message}`}; }
      if (!r) return {out: "% This backend cannot clear bindings"};
      return {out: r.cleared ? `Cleared ${r.cleared} binding${r.cleared === 1 ? "" : "s"}` : "No matching binding", changed: "actions", json: r};
    },
  };

  function respond(raw) {
    const auth = s.auth;
    if (auth.step === "username") {
      auth.username = raw.trim();
      auth.step = "password";
      return {output: "", changed: null};
    }
    const digest = wire.credentialDigest(raw);
    let accepted = false, changed = null;
    if (auth.type === "remote") {
      const {dst, protocol, username} = auth;
      if (/^[ -~]{0,128}$/.test(raw) && (username === undefined || TYPES.word.test(username))) {
        const credentials = protocol === "ssh" ? {digest, length: raw.length} : {password: raw};
        const result = backend.run(s.device, {do: "management", stage: "authenticate", protocol, dst, ...(username === undefined ? {} : {username}), ...credentials});
        changed = "actions";
        if (result.ok) {
          s.auth = null;
          s = frame(result.device, "user", "vty", s);
          s.username = username;
          backend.clock?.(s.device, settings().clock);
          registry.add(s);
          return {output: [`Connected to ${s.device}.`, settings().banner].filter(Boolean).join("\n"), changed};
        }
      }
    } else {
      const m = settings();
      const credential = auth.type === "enable" ? m.enable : wire.lineCredential(m, m.console, auth.username);
      accepted = wire.matchesCredential(credential, digest);
    }
    if (accepted) {
      s.auth = null;
      if (auth.type === "enable") s.mode = "priv";
      else { s.username = auth.username; registry.add(s); }
      return {output: "", changed};
    }
    if (++auth.tries >= 3) {
      s.auth = null;
      if (auth.type === "console") close();
      return {output: "% Sign-in stopped after three incorrect attempts.", changed};
    }
    if (auth.login === "local" && auth.protocol !== "ssh") auth.step = "username";
    return {output: "% Credentials did not match. Try again.", changed};
  }

  /** Run one line. After it, anything the backend did on its own (rebuilt the simulated network) is added to the output as a note. */
  function exec(input) {
    const result = execLine(input), notes = backend.notes?.() || [];
    if (notes.length) result.output = [result.output, ...notes.map(n => `Note: ${n}`)].filter(Boolean).join("\n");
    return result;
  }

  function execLine(input) {
    const expired = expire();
    if (expired) return {output: expired, changed: null};
    if (closed) return {output: "% Session closed.", changed: null};
    const raw = String(input ?? ""), text = raw.trim();
    s.lastInput = now();
    if (s.auth) {
      try { return respond(raw); } catch (e) { return {output: `% ${e.message}`, changed: null}; }
    }
    if (!text || text.startsWith("!")) return {output: "", changed: null};
    const tail = CONFIG_MODES.has(s.mode) && text.match(/^(\S+)\s+(\S+)\s+([\s\S]+)$/);
    const prefix = tail && walk(cmdsFor("config"), tail.slice(1, 3), ctx());
    const isTail = prefix?.live?.some(({c}) => c.tokens[2]?.type?.tail);
    const rawWords = text.split(/\s+/);
    const literalPipe = rawWords.at(-1) === "|" && rawWords.length >= 2 &&
      walk(cmdsFor(s.mode), rawWords, ctx()).live?.some(({c}) => c.tokens.length === rawWords.length && c.tokens.at(-1).type?.allowKeywordAtEnd);
    let [cmdText, ...pipes] = isTail || literalPipe ? [text] : text.split(/\s+\|\s*/);
    // A literal tail (classic: access-list remark TEXT) keeps spaces and punctuation, including pipe characters.
    const words0 = cmdText.trim().split(/\s+/);
    const literalIn = m => CONFIG_MODES.has(s.mode) && !isTail && walk(cmdsFor(m), words0, ctx()).live?.find(({c}) => c.tokens.at(-1)?.type?.literal);
    const literal = literalIn(s.mode) || (s.mode !== "config" && literalIn("config"));
    const rawTail = literal && [...text.matchAll(/\S+/g)][literal.c.tokens.length - 1];
    if (rawTail) { cmdText = text; pipes = []; }
    const wordsOf = isTail ? tail.slice(1) : cmdText.trim().split(/\s+/);
    const sp = split(wordsOf), mode = sp.mode, words = joinRange(sp.words);
    if (!words.length) return {output: "% Command is incomplete", changed: null};
    let use = mode, r = walk(cmdsFor(mode), words, ctx());
    // A config-mode command typed in a sub-mode runs in config mode (and leaves the sub-mode).
    if ((r.error || !r.live.some(x => x.complete || x.c.tokens.length === words.length)) && mode !== "config" && mode !== "priv" && CONFIG_MODES.has(mode)) {
      const r2 = walk(cmdsFor("config"), words, ctx());
      if (!r2.error && r2.live.some(x => x.complete || x.c.tokens.length === words.length)) { r = r2; use = "config"; }
    }
    const full = r.error ? [] : r.live.filter(x => x.complete || x.c.tokens.length === words.length);
    const credential = full[0]?.c.handler === "management.credential" || full[0]?.c.handler.startsWith("management.credential:");
    if (text.endsWith("?") && !credential && !(isTail && full.length) && (!rawTail || /\s\?$/.test(text))) return {output: help(text), changed: null};
    if (!credential && !/^startup-config\s/i.test(text)) s.history.push(text);
    if (r.error) {
      if (r.error === "unknown" && r.at === 0 && words.length === 1 &&
          (mode === "user" || mode === "priv") && !settings().noDomainLookup && /^[a-z0-9][a-z0-9.-]*$/i.test(words[0])) {
        // A word that is not a command might be a host name: ask the name server for real (a DNS query on the wire), or say that there is none to ask.
        const domain = settings().domainName;
        const host = domain && !words[0].includes(".") ? `${words[0]}.${domain}` : words[0];
        let look = null; try { look = backend.run ? backend.run(s.device, {do: "nslookup", name: host}) : null; } catch { look = {ok: false, error: "this device has no IP stack to ask a name server with"}; }
        const head = `% Unknown command "${words[0]}".`;
        return {output: !look ? head : look.ok ? `${head} It is a host name (${host} = ${look.address}, name server ${look.server}), but this CLI does not open sessions to hosts by name: try ping ${words[0]}`
          : `${head} Looked up as a host name ${host}: ${look.error}`, changed: look ? "actions" : null};
      }
      return {output: errorText(r, words, cmdText, cmdsFor(use)), changed: null};
    }
    if (!full.length) return {output: "% Command is incomplete (type ? to see what comes next)", changed: null};
    const {c, values} = full[0];
    if (rawTail && c === literal.c) values[values.length - 1] = text.slice(rawTail.index);
    if (pipes.length && !c.handler.startsWith("show.") && !c.handler.startsWith("tools.")) return {output: "% Only show commands take | json, | include or | exclude", changed: null};

    const context = s, saved = s.mode;
    if (use === "config" && mode !== "config") { s.mode = "config"; clearSelection(); }
    let res;
    try { res = run(c, values, use); } catch (e) { return {output: `% ${e.message}`, changed: null}; }
    // ping and traceroute take the same pipes as show commands: their text and their JSON result.
    const changedByTool = c.handler.startsWith("tools.") ? res.changed : null;
    if (changedByTool && pipes.length) res = {kind: "show", text: res.out, json: res.json};
    if (mode === "priv" && saved !== "priv" && !closed && s === context && res.changed !== "reload" && CONFIG_MODES.has(saved)) s.mode = saved;   // `do`: back where we were

    if (res.kind !== "show") return {output: res.out || "", changed: res.changed || null, ...(res.json ? {json: res.json} : {})};
    let out = res.text, json = res.json;
    for (const p of pipes) {
      const [pw, ...rest] = p.trim().split(/\s+/), arg = rest.join(" ");
      if ("json".startsWith(pw.toLowerCase()) && pw) out = JSON.stringify(json, null, 2);
      else if ("include".startsWith(pw.toLowerCase()) && pw && arg) out = out.split("\n").filter(l => l.includes(arg)).join("\n");
      else if ("exclude".startsWith(pw.toLowerCase()) && pw && arg) out = out.split("\n").filter(l => !l.includes(arg)).join("\n");
      else return {output: `% Unknown pipe "${p.trim()}": use | json, | include WORD or | exclude WORD`, changed: null};
    }
    return {output: out, changed: changedByTool, json};
  }

  function help(text) {
    if (closed || s.auth) return "";
    const body = String(text).replace(/\?$/, ""), trailing = !body.trim() || /\s$/.test(body);
    if (/\|/.test(body)) return ["  json      The same data as JSON", "  include   Only lines that contain a word", "  exclude   Lines that do not contain a word"].join("\n");
    const all = body.trim() ? body.trim().split(/\s+/) : [];
    const sp = split(all), mode = sp.mode, words = joinRange(sp.words);
    const cmds = cmdsFor(mode);
    if (trailing) {
      const r = nextChoices(table, mode, cmds, words, ctx());
      if (r.error) return r.error === "ambiguous" ? `% Ambiguous: "${words[r.at]}" could be ${r.options.join(", ")}` : "% Nothing matches that";
      if (!r.choices.length) return "% Nothing matches that";
      const w = Math.max(...r.choices.map(x => x.word.length)) + 2;
      return r.choices.map(x => `  ${x.word.padEnd(w)}${x.help}`.trimEnd()).join("\n");
    }
    const opts = completions(cmds, words.slice(0, -1), words[words.length - 1], ctx());
    return opts.length ? opts.join("  ") : "% Nothing matches that";
  }

  function complete(line) {
    if (closed || s.auth) return {line, options: []};
    const m = /^(.*?)(\S*)$/.exec(String(line)); const head = m[1], word = m[2];
    if (!word) return {line, options: []};
    const all = head.trim() ? head.trim().split(/\s+/) : [];
    const {mode, words} = split([...all, word]);
    const opts = completions(cmdsFor(mode), words.slice(0, -1), word, ctx());
    if (opts.length === 1) return {line: head + opts[0] + " ", options: opts};
    let common = opts[0] || word;
    for (const o of opts) while (!o.toLowerCase().startsWith(common.toLowerCase())) common = common.slice(0, -1);
    return {line: head + (common.length > word.length ? common : word), options: opts};
  }

  const prompt = () => closed ? "" : s.auth ? (s.auth.step === "username" ? "Username: " : "Password: ") : s.device + (s.range && s.mode === "config-if" ? "(config-if-range)#" : PROMPTS[s.mode]);
  return {
    exec, help, complete, prompt, close, expire, greeting,
    get mode() { return s.mode; }, get device() { return s.device; }, get rootDevice() { return root.device; }, get closed() { return closed; },
    get authenticating() { return !!s.auth; }, get hiddenInput() { return s.auth?.step === "password"; },
    get idleRemaining() { return closed ? Infinity : idleAt(s) - now(); },
    get loggingSynchronous() { return !closed && !!line()?.loggingSynchronous; },
    get history() { return s.history; }, get selection() { return {iface: s.iface ?? null, range: s.range ?? null, pool: s.pool ?? null, vlan: s.vlan ?? null, router: s.router ?? null}; },
  };
}
