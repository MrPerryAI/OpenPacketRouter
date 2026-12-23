// Access-list sequence numbers and match counters: `NN permit ...`, `no NN`, `ip access-list resequence`, `clear access-list counters`.
// A rule in services.acl.lists[NAME] may carry "seq"; one without takes the previous number plus 10 (engine/src/acl.js effectiveSeqs).
// Every edit keeps the array in sequence order and drops the numbers again while they are the plain 10, 20, 30, ... so a list nobody
// numbered stays a list of bare rules in the spec and in the running configuration.
import * as M from "./model.js";
import {acl as aclMod} from "./engine-modules.js";
import {aclRule} from "./undo.js";

const need = (cond, msg) => { if (!cond) throw new Error(msg); };
const {effectiveSeqs, SEQ_STEP, SEQ_MAX} = aclMod;

const list = ctx => { const l = ctx.s.acl && M.services(ctx.model).acl?.lists[ctx.s.acl]; need(l, "Not in access-list configuration"); return l; };

/** Write every number out, so a change does not renumber the entries that had none. */
export function materialize(rules) {
  const seqs = effectiveSeqs(rules);
  need(seqs, "The sequence numbers of this list are out of range: resequence it first");
  rules.forEach((r, i) => { r.seq = seqs[i]; });
}
/** Drop the numbers again while they are 10, 20, 30, ... */
export function tidy(rules) {
  if (rules.every((r, i) => r.seq === (i + 1) * SEQ_STEP)) for (const r of rules) delete r.seq;
}
/** Is this entry in the list already, whatever its number? A real router then changes nothing and says nothing: "If you enter an entry
 *  that matches an already existing entry (except for the sequence number), then no changes are made" (Cisco, IP access list sequence numbering). */
export function listed(rules, rule) {
  const text = ({seq, ...r}) => JSON.stringify(Object.entries(r).sort(([a], [b]) => a < b ? -1 : 1));
  const want = text(rule);
  return rules.some(r => text(r) === want);
}
/** Append like a line without a number: the next free multiple of 10 after the last entry. */
export function append(rules, rule) {
  if (listed(rules, rule)) return;
  const seqs = effectiveSeqs(rules);
  need(seqs && (seqs.length ? seqs[seqs.length - 1] : 0) + SEQ_STEP <= SEQ_MAX, "The sequence numbers of this list are used up: resequence it first");
  rules.push(rule);
}
export function insert(rules, seq, rule) {
  if (listed(rules, rule)) return;
  materialize(rules);
  need(!rules.some(r => r.seq === seq), `Sequence number ${seq} is already used in this list`);
  let at = rules.findIndex(r => r.seq > seq); if (at < 0) at = rules.length;
  rules.splice(at, 0, {...rule, seq}); tidy(rules);
}
export function removeAt(rules, at) {
  materialize(rules); rules.splice(at, 1); tidy(rules);
}

export const ACLSEQ_HANDLERS = {
  "acl.rule-seq": (ctx, [seq, src, dst, type], leaf) => insert(list(ctx), +seq, aclRule(src, dst, type, leaf)),
  "acl.rule-seq-proto": (ctx, [seq, proto, src, dst], action) => insert(list(ctx), +seq, aclRule(src, dst, undefined, `${action}/${proto}`)),
  "acl.remark": (ctx, [seq, text]) => {
    need(/^\d+$/.test(ctx.s.acl), "Remarks are kept in numbered access lists (named lists have no remark lines here)");
    if (text === undefined) append(list(ctx), {remark: seq}); else insert(list(ctx), +seq, {remark: text});
  },
  "acl.no-seq": (ctx, [seq]) => {
    const l = list(ctx), at = (effectiveSeqs(l) || []).indexOf(+seq);
    need(at >= 0, `No rule with sequence number ${seq} in this list`);
    removeAt(l, at);
  },
  "acl.resequence": (ctx, [name, start, step]) => {
    const l = M.services(ctx.model).acl?.lists[name]; need(l, `No access list named ${name}`);
    need(l.length, "This list has no entries to resequence");
    need(+start + (l.length - 1) * +step <= SEQ_MAX, `Starting at ${start} in steps of ${step}, the last entry would pass ${SEQ_MAX}`);
    l.forEach((r, i) => { r.seq = +start + i * +step; }); tidy(l);
  },
};
