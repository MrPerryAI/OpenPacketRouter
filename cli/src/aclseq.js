// Access-list sequence numbers and match counters: `NN permit ...`, `no NN`, `ip access-list resequence`, `clear access-list counters`.
// A rule in services.acl.lists[NAME] may carry "seq"; one without takes the previous number plus 10 (engine/src/acl.js effectiveSeqs).
// Every edit keeps the array in sequence order and drops the numbers again while they are the plain 10, 20, 30, ... so a list nobody
// numbered stays a list of bare rules in the spec and in the running configuration.
import * as M from "./model.js";
import {acl as aclMod} from "./engine-modules.js";
import {listRule, isStandardList, refuseOldStandard} from "./classic.js";

const need = (cond, msg) => { if (!cond) throw new Error(msg); };
const {effectiveSeqs, SEQ_STEP, SEQ_MAX} = aclMod;

const list = ctx => { const l = ctx.s.acl && M.services(ctx.model).acl?.lists[ctx.s.acl]; need(l, "Not in access-list configuration"); return l; };

/** The rule a permit or deny line in the selected list means; `leaf` is "permit" or "permit/tcp". */
export function typedRule(ctx, match, leaf) {
  const [action, proto] = leaf.split("/");
  return listRule(action, proto ? `${proto} ${match}` : match, isStandardList(M.services(ctx.model).acl, ctx.s.acl));
}
/** The same for a line that adds a rule. */
function addedRule(ctx, match, leaf) {
  const proto = leaf.split("/")[1];
  if (!ctx.fromFile && isStandardList(M.services(ctx.model).acl, ctx.s.acl)) refuseOldStandard(proto ? `${proto} ${match}` : match);
  return typedRule(ctx, match, leaf);
}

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
/** Where this entry is in the list already, whatever its number, or -1. A real router then changes nothing and says nothing: "If you enter an
 *  entry that matches an already existing entry (except for the sequence number), then no changes are made" (Cisco, IP access list sequence
 *  numbering). */
function find(rules, rule) {
  const text = ({seq, ...r}) => JSON.stringify(Object.entries(r).sort(([a], [b]) => a < b ? -1 : 1));
  const want = text(rule);
  return rules.findIndex(r => text(r) === want);
}
export const listed = (rules, rule) => find(rules, rule) >= 0;
// Remarks are not entries. A real router keeps the same remark in front of different entries and refuses it a second time for one entry ("Duplicate
// remark statement", reported from IOS in github.com/ansible-collections/cisco.ios/issues/695). `typed` counts, for one list in one session, the
// remarks at its end that wait for the entry this session types next.
/** Is this remark already in the run of remarks on one side of position `at`? */
function remarkNear(rules, at, step, text) {
  for (let k = at; rules[k]?.remark !== undefined; k += step) if (rules[k].remark === text) return true;
  return false;
}
/** The entry typed is already at `at`: a remark just typed for it that it has already goes again. */
function entryRepeated(rules, at, typed) {
  for (let n = typed.n, k = rules.length - 1; n > 0 && rules[k]?.remark !== undefined; n--, k--) if (remarkNear(rules, at - 1, -1, rules[k].remark)) rules.splice(k, 1);
  typed.n = 0;
}
/** Append like a line without a number: the next free multiple of 10 after the last entry. */
export function append(rules, rule, typed = {n: 0}) {
  const remark = rule.remark !== undefined;
  if (remark) { if (remarkNear(rules, rules.length - 1, -1, rule.remark)) return; }
  else { const at = find(rules, rule); if (at >= 0) return entryRepeated(rules, at, typed); }
  const seqs = effectiveSeqs(rules);
  need(seqs && (seqs.length ? seqs[seqs.length - 1] : 0) + SEQ_STEP <= SEQ_MAX, "The sequence numbers of this list are used up: resequence it first");
  rules.push(rule);
  typed.n = remark ? typed.n + 1 : 0;
}
export function insert(rules, seq, rule, typed = {n: 0}) {
  if (rule.remark === undefined) { const at = find(rules, rule); if (at >= 0) return entryRepeated(rules, at, typed); }
  materialize(rules);
  let at = rules.findIndex(r => r.seq > seq); if (at < 0) at = rules.length;
  // the remark it already has at this place, for the entry before or after it
  if (rule.remark !== undefined && (remarkNear(rules, at - 1, -1, rule.remark) || remarkNear(rules, at, 1, rule.remark))) return tidy(rules);
  need(!rules.some(r => r.seq === seq), `Sequence number ${seq} is already used in this list`);
  rules.splice(at, 0, {...rule, seq}); tidy(rules);
}
/** This session's count of waiting remarks for a list. */
export const typedFor = (ctx, name) => (ctx.remarks || {})[name] ||= {n: 0};
export function removeAt(rules, at) {
  materialize(rules); rules.splice(at, 1); tidy(rules);
}

export const ACLSEQ_HANDLERS = {
  "acl.ios": (ctx, [match], leaf) => append(list(ctx), addedRule(ctx, match, leaf), typedFor(ctx, ctx.s.acl)),
  "acl.ios-seq": (ctx, [seq, match], leaf) => insert(list(ctx), +seq, addedRule(ctx, match, leaf), typedFor(ctx, ctx.s.acl)),
  "acl.remark": (ctx, [seq, text]) => {
    const typed = typedFor(ctx, ctx.s.acl);
    if (text === undefined) append(list(ctx), {remark: seq}, typed); else insert(list(ctx), +seq, {remark: text}, typed);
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
