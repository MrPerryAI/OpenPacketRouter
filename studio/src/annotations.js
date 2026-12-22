// Text notes and boxes drawn on the map. They are kept beside the device positions in the project and never change the network.
// Anyone may have written a project file or share link, so everything read is bounded and rebuilt field by field.
export const MAX_ITEMS = 100, MAX_TEXT = 500, MAX_LABEL = 60;
/** The grouping colors, besides the plain default (which is not stored). */
export const COLORS = [["", "No color"], ["blue", "Blue"], ["green", "Green"], ["orange", "Orange"]];
const EDGE = 4000, MIN_W = 40, MIN_H = 30, MAX_SIDE = 2000;

const clamp = (v, lo, hi) => Math.round(Math.max(lo, Math.min(hi, v)));
const string = (v, max) => typeof v === "string" ? v.slice(0, max) : "";

/** One item with only the fields that are understood, or null. */
export function cleanAnnotation(a) {
  if (!a || (a.type !== "note" && a.type !== "box") || !Number.isFinite(a.x) || !Number.isFinite(a.y)) return null;
  const out = {type: a.type, x: clamp(a.x, -EDGE, EDGE), y: clamp(a.y, -EDGE, EDGE)};
  if (a.type === "note") out.text = string(a.text, MAX_TEXT);
  else Object.assign(out, {w: clamp(Number.isFinite(a.w) ? a.w : 260, MIN_W, MAX_SIDE), h: clamp(Number.isFinite(a.h) ? a.h : 160, MIN_H, MAX_SIDE), label: string(a.label, MAX_LABEL)});
  if (COLORS.some(([id]) => id && id === a.color)) out.color = a.color;
  return out;
}

export function cleanAnnotations(list) {
  const out = [];
  if (Array.isArray(list)) for (const a of list) {
    const item = cleanAnnotation(a);
    if (item && out.push(item) === MAX_ITEMS) break;
  }
  return out;
}

/** A note's text as the lines drawn on the map: its own line breaks, long lines folded between words. */
export function noteLines(text, width = 28) {
  const lines = [];
  for (let line of text.split("\n")) {
    while (line.length > width) {
      let cut = line.lastIndexOf(" ", width);
      if (cut < 1) cut = width;
      lines.push(line.slice(0, cut));
      line = line.slice(cut).replace(/^ /, "");
    }
    lines.push(line);
  }
  return lines;
}
