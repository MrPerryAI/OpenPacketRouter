// Student guides in Studio: a small, safe Markdown renderer (no raw HTML ever reaches the page; links only to relative
// files) that puts a "run in console" button on CLI commands (show / ping / traceroute) and picks the device from the text.
const esc = s => String(s).replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"})[c]);
const VERBS = /^(show|ping|traceroute)\s/;
const SAFE_HREF = /^(?![a-z][a-z0-9+.-]*:|\/\/|#)[^\s"'<>\\]+$/i;   // relative files only
const HEADING = /^(#{1,6})\s+(.*)/;
const UNORDERED_ITEM = /^\s*[-*]\s+/;
const ORDERED_ITEM = /^\s*\d+\.\s+/;
const DEVELOPER_HEADING = /^(?:Run it|For developers)\b/i;
const DEVELOPER_REFERENCE = /\b(?:opr-cli\.mjs|openpacketrouter\.mjs|spec\.json|actions\.json)\b|\|\s*json\b|--text\b/i;

// Filter before rendering so hidden commands cannot add buttons or change the selected device.
// A developer section includes its subsections, up to the next heading of equal or higher rank.
function studentLines(lines) {
  const visible = [];
  let section = [], depth = 0, hiddenDepth = null, fenced = false;
  function flush() {
    if (hiddenDepth !== null && depth > hiddenDepth) return;
    const heading = section[0]?.match(HEADING)?.[2] ?? "";
    if (DEVELOPER_HEADING.test(heading) || section.some(line => DEVELOPER_REFERENCE.test(line))) {
      hiddenDepth = depth;
    } else {
      hiddenDepth = null;
      visible.push(...section);
    }
  }
  for (const line of lines) {
    const heading = !fenced && line.match(HEADING);
    if (heading) {
      flush();
      section = [];
      depth = heading[1].length;
    }
    section.push(line);
    if (/^```/.test(line)) fenced = !fenced;
  }
  flush();
  return visible;
}

// Keep command lists together ("show ... and show ... on both routers").
// Only a direct suffix names the source. Descriptions like "learned from R2"
// after a command describe the output instead.
function commandDevice(text, start, end, devices, fallback) {
  const mask = s => s.replace(/`[^`]*`/g, token => VERBS.test(token.slice(1)) ? "COMMAND" : token);
  const sentences = mask(text.slice(0, start)).split(/[.!?](?=\s)|;\s/);
  const before = sentences.pop();
  const after = mask(text.slice(end)).replace(/^(?:,?\s+(?:and |or )?COMMAND)*/i, "");
  const sources = /\b(on|from)\s+(?:`|\*\*)?([\w-]+)(?:`|\*\*)?(?:\s+and\s+(?:then |from |on )?(?:`|\*\*)?([\w-]+))?/gi;
  const group = /^(each|both|all|every)$/i;
  function source(s, suffix) {
    for (const m of [...s.matchAll(sources)].reverse()) {
      if (suffix && s.slice(0, m.index).trim()) continue;
      if (group.test(m[2])) return null;
      if (!devices.includes(m[2])) continue;
      if (devices.includes(m[3]) || group.test(m[3])) return null;
      if (!suffix && /^from$/i.test(m[1]) && /\bping\b/i.test(s.slice(0, m.index))) continue;
      return m[2];
    }
  }
  const target = source(after, true);
  if (target !== undefined) return target;
  const previous = source(before, false);
  if (previous !== undefined) return previous;
  // A short introduction can be a separate sentence ("From A. Run ...").
  const intro = sentences.at(-1)?.trim();
  if (intro && /^(from|on)\s/i.test(intro) && !intro.includes("COMMAND")) {
    const context = source(intro, false);
    if (context !== undefined) return context;
  }
  return fallback;
}

/** Render guide Markdown. `devices`: node names; `fallback`: device used for commands before any device is named. */
export function renderGuide(md, devices = [], fallback = null, {student = true, headingOffset = 1, links = true, images = true, present = null} = {}) {
  let dev = fallback;
  const nameIn = text => [...text.matchAll(/\b[Oo]n (?:`)?([\w-]+)/g)].map(x => x[1]).filter(n => devices.includes(n)).pop()
    || [...text.matchAll(/(?:`|\*\*)([\w-]+)(?:`|\*\*)/g)].map(x => x[1]).filter(n => devices.includes(n)).pop();
  const button = (cmd, target = dev) => target && (!present || present.includes(target)) && !cmd.includes(">") ? ` <button type="button" class="run-cmd" data-device="${esc(target)}" data-cmd="${esc(cmd)}" title="Run on ${esc(target)}">▶ run on ${esc(target)}</button>` : "";
  const inline = text => {
    const inherited = dev;
    dev = nameIn(text) || dev;
    let out = "", rest = text;
    const re = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*|(!?)\[([^\]]+)\]\(([^)\s]+)\)/;
    for (let m; (m = re.exec(rest));) {
      out += esc(rest.slice(0, m.index)); rest = rest.slice(m.index + m[0].length);
      if (m[1] !== undefined) {
        const end = text.length - rest.length, start = end - m[0].length;
        const fallback = nameIn(text.slice(0, start)) || inherited;
        out += `<code>${esc(m[1])}</code>${VERBS.test(m[1]) ? button(m[1], commandDevice(text, start, end, devices, fallback)) : ""}`;
      } else if (m[2] !== undefined) out += `<strong>${esc(m[2])}</strong>`;
      else if (m[3] !== undefined) out += `<em>${esc(m[3])}</em>`;
      else if (!(m[4] ? images : links) || !SAFE_HREF.test(m[6])) out += esc(m[5]);
      else if (m[4]) out += `<img src="${esc(m[6])}" alt="${esc(m[5])}">`;
      else out += `<a href="${esc(m[6])}" target="_blank" rel="noopener">${esc(m[5])}</a>`;
    }
    return out + esc(rest);
  };
  const source = String(md).replace(/\p{Bidi_Control}/gu, "").replace(/\r/g, "").split("\n");
  const lines = student ? studentLines(source) : source, out = [];
  for (let i = 0; i < lines.length;) {
    const l = lines[i];
    if (/^```/.test(l)) {
      const body = []; i++;
      while (i < lines.length && !/^```/.test(lines[i])) body.push(lines[i++]); i++;
      out.push(`<pre>${body.map(b => `${esc(b)}${VERBS.test(b.trim()) ? button(b.trim()) : ""}`).join("\n")}</pre>`);
    } else if (l.startsWith("<!--")) {
      while (i < lines.length && !lines[i++].includes("-->")) { /* skip Markdown comments */ }
    } else if (/^#{1,6}\s/.test(l)) { const n = Math.min(6, l.match(/^#+/)[0].length + headingOffset); out.push(`<h${n}>${inline(l.replace(/^#+\s*/, ""))}</h${n}>`); i++; }
    else if (/^\s*\|/.test(l)) {
      const rows = []; while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(lines[i++]);
      const cells = row => {
        const values = [""];
        for (const token of row.trim().replace(/^\||\|$/g, "").matchAll(/`[^`]+`|[^`|]+|[`|]/g)) {
          if (token[0] === "|") values.push("");
          else values[values.length - 1] += token[0];
        }
        return values.map(value => value.trim());
      };
      const body = rows.filter(r => !/^\s*\|[\s:|-]+\|?\s*$/.test(r)); const head = body.shift();
      if (head) out.push(`<table><thead><tr>${cells(head).map(c => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${body.map(r => { dev = nameIn(r) || dev; return `<tr>${cells(r).map(c => `<td>${inline(c)}</td>`).join("")}</tr>`; }).join("")}</tbody></table>`);
    } else if (UNORDERED_ITEM.test(l) || ORDERED_ITEM.test(l)) {
      const ordered = ORDERED_ITEM.test(l);
      const marker = ordered ? ORDERED_ITEM : UNORDERED_ITEM;
      const tag = ordered ? "ol" : "ul";
      const items = [];
      while (i < lines.length && marker.test(lines[i])) {
        const indent = lines[i].match(marker)[0].length;
        let item = lines[i++].slice(indent);
        while (i < lines.length && lines[i].startsWith(" ".repeat(indent)) && lines[i].trim()
          && !UNORDERED_ITEM.test(lines[i]) && !ORDERED_ITEM.test(lines[i])) {
          item += " " + lines[i++].trim();
        }
        items.push(`<li>${inline(item)}</li>`);
      }
      out.push(`<${tag}>${items.join("")}</${tag}>`);
    } else if (!l.trim()) i++;
    else { const para = []; while (i < lines.length && lines[i].trim() && !/^(```|#{1,6}\s|\s*\||\s*[-*]\s|\s*\d+\.\s)/.test(lines[i])) para.push(lines[i++]); const t = para.join(" "); out.push(`<p>${inline(t)}</p>`); }
  }
  return out.join("\n");
}

export function renderInstructions(text, nodes) {
  const first = nodes.find(n => n.kind === "router") ?? nodes.find(n => n.kind !== "switch");
  return renderGuide(text, nodes.map(n => n.name), first?.name, {student: false, links: false, images: false});
}
