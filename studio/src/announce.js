// What a screen reader is told: new console output and the result of a test. Components show it in a hidden polite log.
const KEEP = 8, LINE = 160, WAIT = 200;
const listeners = new Set();
let queue = [], timer = null;

/** The text as it is read out: no blank lines, and the middle of a long output left out. */
export function spoken(text) {
  const lines = String(text).split("\n").map(l => l.trimEnd()).filter(l => l.trim()).map(l => l.length > LINE * 4 ? `${l.slice(0, LINE)} (line cut)` : l);
  if (lines.length <= KEEP * 2) return lines.join("\n");
  return [...lines.slice(0, KEEP), `${lines.length - KEEP * 2} lines are left out here. Read them on the screen.`, ...lines.slice(-KEEP)].join("\n");
}

export function listen(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Read `text` out soon, together with whatever else arrives meanwhile. `shown` says, at that moment, whether its window is on screen. */
export function say(text, shown = () => true) {
  if (!listeners.size || !text) return;
  queue.push({text, shown});
  timer ??= setTimeout(() => {
    const said = spoken(queue.filter(x => x.shown()).map(x => x.text).join("\n"));
    queue = []; timer = null;
    if (said) for (const listener of listeners) listener(said);
  }, WAIT);
}
