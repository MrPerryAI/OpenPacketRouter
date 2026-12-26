// One action keeps one identity while its object is replaced (a device renamed, a new start time, undo and redo). It is what ties the
// project's list, the record of a run and a waiting action together. It lives only in memory: files and links never hold it.
const first = new WeakMap();
export const actionId = action => first.get(action) ?? action;
/** `next` is `old` rewritten: the same action. Returns `next`. */
export function sameAction(next, old) { if (next !== old) first.set(next, actionId(old)); return next; }
