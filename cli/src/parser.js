// Turns command definition files (cli/commands/*.json) into a matcher with help and completion.
//
// A definition: {"modes": [...], "kinds": [...]?, "models": [...]?, "syntax": "ip route PREFIX NEXTHOP", "args": {"PREFIX": "ipv4-prefix"},
//                "help": {"ip": "...", "PREFIX": "..."}, "handler": "static.add", "enter": "config-if"?, "layer3": true?}
// "layer3" marks a routing command: a switch model that works at layer 2 only refuses it.
// Lower-case words are keywords (any unique prefix is accepted); UPPER-CASE words are typed arguments.

import {typeOf} from "./types.js";

/** Compile one or more definition files ({feature, commands: [...]}) into a command table. Throws on a bad definition. */
export function compile(files) {
  const commands = [], problems = [];
  for (const file of files) {
    for (const [i, d] of (file.commands || []).entries()) {
      const where = `${file.feature || "?"}: command ${i} ("${d.syntax}")`;
      if (typeof d.syntax !== "string" || !d.syntax.trim()) { problems.push(`${where}: no syntax`); continue; }
      if (!Array.isArray(d.modes) || !d.modes.length) problems.push(`${where}: no modes`);
      if (typeof d.handler !== "string") problems.push(`${where}: no handler`);
      const tokens = d.syntax.trim().split(/\s+/).map(w => {
        if (/^[A-Z][A-Z0-9_-]*$/.test(w)) {
          const tname = (d.args || {})[w], type = typeOf(tname);
          if (!type) problems.push(`${where}: argument ${w} has unknown type "${tname}"`);
          return {arg: w, type: type || {test: () => false, hint: w, help: ""}};
        }
        if (!/^[/-]?[a-z0-9][a-z0-9._:-]*$/.test(w)) problems.push(`${where}: "${w}" is neither a keyword nor an ARGUMENT`);
        return {lit: w};
      });
      if (tokens.slice(0, -1).some(t => t.type?.rest)) problems.push(`${where}: a rest argument must be last`);
      commands.push({feature: file.feature, syntax: d.syntax.trim(), modes: d.modes || [], kinds: d.kinds || null, models: d.models || null, layer3: !!d.layer3,
        tokens, help: d.help || {}, yields: !!d.yields, handler: d.handler, enter: d.enter || null});
    }
  }
  if (problems.length) throw new Error("bad command definitions:\n  " + problems.join("\n  "));
  // One help line per keyword and mode: the first definition that explains it.
  const helpIndex = new Map(), firstIndex = new Map();
  for (const c of commands) c.tokens.forEach(t => {
    if (!t.lit || !c.help[t.lit]) return;
    if (t === c.tokens[0]) for (const m of c.modes) { const k = `${m}|${t.lit}`; if (!firstIndex.has(k)) firstIndex.set(k, c.help[t.lit]); }   // "ssh" starts a command of its own and also ends "show ssh"
    for (const m of c.modes) { const k = `${m}|${t.lit}`; if (!helpIndex.has(k)) helpIndex.set(k, c.help[t.lit]); }
    if (!helpIndex.has(`*|${t.lit}`)) helpIndex.set(`*|${t.lit}`, c.help[t.lit]);
  });
  return {
    commands,
    helpFor: (mode, word) => helpIndex.get(`${mode}|${word}`) || helpIndex.get(`*|${word}`) || "",
    firstHelp(mode, word) { return firstIndex.get(`${mode}|${word}`) || this.helpFor(mode, word); },   // for the word a command starts with
  };
}

/** The commands available in a mode for a device kind and model. */
export const available = (table, mode, kind, model) => table.commands.filter(c => c.modes.includes(mode) &&
  (!c.kinds || c.kinds.includes(kind)) && (!c.models || c.models.includes(model)));

/**
 * Match whole words against commands. Returns {live: [{c, values}]} with the commands still possible after the
 * words, or {error: "unknown" | "ambiguous", at: index, options?}.
 * A keyword typed in full beats one it is a prefix of; a keyword beats an argument.
 */
export function walk(cmds, words, ctx, execute = false) {
  return walkFrom(cmds.map(c => ({c, values: []})), words, ctx, 0, execute);
}

function walkFrom(live, words, ctx, start, execute) {
  for (let i = start; i < words.length; i++) {
    const w = words[i], lw = w.toLowerCase();
    const here = live.filter(x => x.c.tokens.length > i);
    const lits = here.filter(x => x.c.tokens[i].lit);
    let next = lits.filter(x => x.c.tokens[i].lit === lw);
    if (!next.length) {
      const pre = lits.filter(x => x.c.tokens[i].lit.startsWith(lw));
      const distinct = [...new Set(pre.map(x => x.c.tokens[i].lit))];
      if (distinct.length > 1) {
        // Later words can rule out a keyword, but a bare shared prefix stays ambiguous.
        const branches = distinct.map(word => ({word, result: walkFrom(pre.filter(x => x.c.tokens[i].lit === word), words, ctx, i + 1, execute)}));
        let viable = branches.filter(({result}) => result.error !== "unknown");
        // Only execution can prefer an established complete command. Keep all choices for help and Tab.
        if (execute && viable.some(b => b.result.live?.some(({c}) => !c.yields && c.tokens.length === words.length))) {
          viable = viable.filter(b => !b.result.live?.every(({c}) => c.yields));
        }
        if (viable.length === 1) return viable[0].result;
        if (!viable.length) return branches.reduce((best, {result}) => result.at > best.at ? result : best, branches[0].result);
        return {error: "ambiguous", at: i, options: viable.map(({word}) => word).sort()};
      }
      next = pre;
    }
    if (!next.length || (i === words.length - 1 && next.every(x => x.c.tokens.length > words.length))) {
      const args = here.filter(x => x.c.tokens[i].arg && x.c.tokens[i].type.test(w, ctx))
      .map(x => { const t = x.c.tokens[i].type; return {c: x.c, values: [...x.values, t.normalize ? t.normalize(w, ctx) : w]}; });
      next = next.length ? [...next, ...args.filter(x => x.c.tokens.length === words.length && x.c.tokens[i].type.allowKeywordAtEnd)] : args;
    }
    if (!next.length) return {error: "unknown", at: i};
    if (next.some(x => x.c.tokens[i].type?.rest)) {
      return {live: next.filter(x => x.c.tokens[i].type?.rest)
        .map(x => ({c: x.c, values: [...x.values.slice(0, -1), words.slice(i).join(" ")], complete: true}))};
    }
    live = next;
  }
  return {live};
}

/** Choices for the word after `words` (help after a space): [{word, help, arg?}] plus {word: "<cr>"} when complete. */
export function nextChoices(table, mode, cmds, words, ctx) {
  let r = walk(cmds, words, ctx);
  // A shared beginning that the words after it still leave open (`sh v br`) means what running the line means.
  if (r.error === "ambiguous" && r.at < words.length - 1) {
    const run = walk(cmds, words, ctx, true);
    if (run.live?.some(({c}) => c.tokens.length === words.length)) r = run;
  }
  if (r.error) return r;
  const rows = new Map();
  for (const {c, complete} of r.live) {
    if (complete || c.tokens.length === words.length) { rows.set("<cr>", {word: "<cr>", help: ""}); continue; }
    const t = c.tokens[words.length];
    if (t.lit) { if (!rows.has(t.lit)) rows.set(t.lit, {word: t.lit, help: words.length === 0 ? table.firstHelp(mode, t.lit) : c.help[t.lit] || table.helpFor(mode, t.lit)}); }
    else if (t.type.complete) for (const p of t.type.complete(ctx)) rows.set(p, rows.get(p) || {word: p, help: c.help[t.arg] || t.type.help, arg: true});
    else { const k = `${t.type.hint}|${c.help[t.arg] || t.type.help}`; if (!rows.has(k)) rows.set(k, {word: t.type.hint, help: c.help[t.arg] || t.type.help, arg: true, general: !c.help[t.arg]}); }
  }
  // a command with no help of its own for a placeholder does not list it a second time beside one that has
  const specific = new Set([...rows.values()].filter(x => x.arg && !x.general).map(x => x.word));
  const list = [...rows.values()].filter(x => !(x.general && specific.has(x.word))).map(({general, ...x}) => x);
  list.sort((a, b) => a.word === "<cr>" ? 1 : b.word === "<cr>" ? -1 : a.word.localeCompare(b.word));
  return {choices: list};
}

/** Words that complete a partial last word (help right after letters, and Tab). Keywords and known interface names only. */
export function completions(cmds, words, partial, ctx) {
  const r = walk(cmds, words, ctx);
  if (r.error) return [];
  const out = new Set(), lp = partial.toLowerCase();
  for (const {c, complete} of r.live) {
    if (complete) continue;
    const t = c.tokens[words.length]; if (!t) continue;
    if (t.lit) { if (t.lit.startsWith(lp)) out.add(t.lit); }
    else if (t.type.complete) for (const p of t.type.complete(ctx)) if (p.toLowerCase().startsWith(lp)) out.add(p);
  }
  return [...out].sort();
}
