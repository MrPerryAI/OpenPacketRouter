// Keyboard model shared by tab strips and radio groups: one tab stop (the selected item), arrow keys move and select.
/** onKeyDown for a tablist or radiogroup: moves focus to the neighbouring enabled item matching `selector` and activates it (click). Returns the item or null. */
export function arrowKeys(e, selector, {vertical = false, home = true} = {}) {
  const prev = vertical ? ["ArrowLeft", "ArrowUp"] : ["ArrowLeft"], next = vertical ? ["ArrowRight", "ArrowDown"] : ["ArrowRight"];
  const items = [...e.currentTarget.querySelectorAll(selector)].filter(b => !b.disabled && b.getAttribute("aria-disabled") !== "true");
  const at = items.indexOf(document.activeElement);
  if (at < 0 || e.altKey || e.ctrlKey || e.metaKey) return null;
  let to = null;
  if (next.includes(e.key)) to = items[(at + 1) % items.length];
  else if (prev.includes(e.key)) to = items[(at - 1 + items.length) % items.length];
  else if (home && e.key === "Home") to = items[0];
  else if (home && e.key === "End") to = items[items.length - 1];
  if (!to) return null;
  e.preventDefault();
  to.focus();
  to.click();
  return to;
}
