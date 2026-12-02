// Screen handling for interactive terminals: wrap long lines at `terminal width` and cut output into pages of
// `terminal length` lines with a --More-- prompt (teaching model: modelled on the documented behaviour of console
// paging, not compared with real equipment). Pure functions; the terminal program supplies the keys.

/** Break every line longer than `width` columns into several lines. width 0 leaves lines alone. */
export function wrapText(text, width) {
  if (!(width > 0)) return text;
  return String(text).split("\n").map(line => {
    const parts = [];
    for (let i = 0; i < line.length; i += width) parts.push(line.slice(i, i + width));
    return parts.length ? parts.join("\n") : line;
  }).join("\n");
}

/**
 * Print `text` through `write`, a screenful at a time. `length` is the lines per screen (0 = no paging); `ask()` resolves
 * "page" (space: next screen), "line" (enter: one more line) or "quit" (q: stop) after a --More-- prompt.
 */
export async function paged(text, {length, width}, write, ask) {
  const lines = wrapText(text, width).split("\n");
  if (!(length > 0) || lines.length < length) { write(lines.join("\n") + "\n"); return; }
  let at = 0, step = length - 1;
  while (at < lines.length) {
    const n = Math.min(step, lines.length - at);
    write(lines.slice(at, at + n).join("\n") + "\n");
    at += n;
    if (at >= lines.length) return;
    write(" --More-- ");
    const key = await ask();
    write("\r         \r");
    if (key === "quit") return;
    step = key === "line" ? 1 : length - 1;
  }
}
