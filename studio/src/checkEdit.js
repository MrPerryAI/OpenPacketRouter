// The check editor's pure parts: what a draft becomes when it is saved, and moving a check in the list.
import {CHECK_KINDS, validNumberText} from "../../cli/src/checks.js";

/** A draft as it is stored: the sentence, the fields its kind uses, the hint and whether it is quiet; nothing empty, numbers as numbers. */
export function cleanCheck(draft) {
  const out = {type: draft.type, text: String(draft.text ?? "").trim()};
  for (const f of CHECK_KINDS[draft.type]?.fields ?? []) {
    let value = draft[f.key];
    if (f.type === "reach") { if (value === false) out[f.key] = false; continue; }
    if (f.type === "flag") { if (value === true) out[f.key] = true; continue; }
    if (typeof value === "string") value = value.trim();
    if (value === undefined || value === "") continue;
    out[f.key] = f.type === "number" && validNumberText(f, value) ? Number(value) : value;
  }
  const hint = String(draft.hint ?? "").trim();
  if (hint) out.hint = hint;
  if (draft.quiet === true) out.quiet = true;
  return out;
}

/** The parts of a stored check the editor can show: plain values only, whatever the project file holds. */
export function draftFields(check) {
  if (!check || typeof check !== "object" || Array.isArray(check)) return {};
  return Object.fromEntries(Object.entries(check).filter(([key, v]) => key !== "__proto__" && ["string", "number", "boolean"].includes(typeof v)));
}

/** A copy of the list with item `i` moved `by` places, or the list unchanged at either end. */
export function moveCheck(list, i, by) {
  const next = [...list], j = i + by;
  if (j < 0 || j >= next.length) return next;
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

/** "SW1 FastEthernet0/8" for every port that is err-disabled in the running network. `stateOf` is the live state of a device. */
export function errDisabledNow(nodes, stateOf) {
  return nodes.filter(n => n.kind === "switch").flatMap(n => (stateOf(n.name).errdisabled ?? []).map(e => `${n.name} ${e.port}`));
}

/** cleanCheck writes fields in definition order. Display choices do not change the test. */
export function checkKey(draft) {
  const {text, hint, quiet, ...fields} = cleanCheck(draft);
  if (fields.type === "neighbor" && fields.device > fields.neighbor)
    [fields.device, fields.neighbor] = [fields.neighbor, fields.device];
  return JSON.stringify(fields);
}
