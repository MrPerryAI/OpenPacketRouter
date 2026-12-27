// Multicast groups and IGMP snooping on the command line: the model edits, the lines of the running configuration, the show commands and
// `multicast send`. A switch keeps its settings as services.igmp (the spec's `igmp` key; `off` holds settings typed before snooping was
// turned on), a PC or server the groups it is in as services.multicast. The behaviour is the engine's (engine/src/igmp.js).
import {igmp as engine} from "./engine-modules.js";
import * as M from "./model.js";

const need = (ok, message) => { if (!ok) throw new Error(message); };
const SPELLING = {queryInterval: "querier query-interval", queryResponseInterval: "querier max-response-time", querierInterval: "querier timer expiry",
  startupQueryCount: "querier startup-query count", startupQueryInterval: "querier startup-query interval", lastMemberCount: "last-member-query-count",
  lastMemberInterval: "last-member-query-interval", membershipInterval: "membership-interval"};
const scale = key => key === "lastMemberInterval" ? 1000 : 1;   // typed in milliseconds, kept in seconds
const WAITING = {out: "Setting saved. Turn IGMP snooping on (ip igmp snooping) to put it into effect."};
const OFF = "IGMP snooping is off on this switch (ip igmp snooping turns it on): multicast is flooded to every port of its VLAN.";

/** Change a setting; with snooping never turned on it is kept and waits. */
function set(ctx, change) {
  const s = M.services(ctx.model), g = s.igmp || {off: true};
  change(g);
  if (g.off && Object.keys(g).length === 1) delete s.igmp; else s.igmp = g;
  return s.igmp?.off ? WAITING : undefined;
}
/** `no ...`: nothing to remove when there are no settings at all. */
const unset = (ctx, key) => { const g = M.services(ctx.model).igmp; if (!g) return; delete g[key]; if (g.off && Object.keys(g).length === 1) delete M.services(ctx.model).igmp; };
const vlanList = v => Array.isArray(v) ? v : [v];

export const IGMP_HANDLERS = {
  "igmp.on": ctx => { const s = M.services(ctx.model); s.igmp ||= {}; delete s.igmp.off; },
  "igmp.off": ctx => {
    const s = M.services(ctx.model);
    if (!s.igmp) return;
    if (Object.keys(s.igmp).some(k => k !== "off")) s.igmp.off = true; else delete s.igmp;
  },
  "igmp.vlan-on": (ctx, [vlans]) => {
    const g = M.services(ctx.model).igmp;
    if (g?.vlansOff) { g.vlansOff = g.vlansOff.filter(v => !vlanList(vlans).includes(v)); if (!g.vlansOff.length) unset(ctx, "vlansOff"); }
    if (!M.services(ctx.model).igmp || M.services(ctx.model).igmp.off) return {out: "IGMP snooping is off on this switch. ip igmp snooping turns it on for every VLAN."};
  },
  "igmp.vlan-off": (ctx, [vlans]) => set(ctx, g => { g.vlansOff = [...new Set([...(g.vlansOff || []), ...vlanList(vlans)])].sort((a, b) => a - b); }),
  "igmp.querier": ctx => set(ctx, g => { g.querier = true; }),
  "igmp.no-querier": ctx => unset(ctx, "querier"),
  "igmp.timer": (ctx, [value], key) => set(ctx, g => { g[key] = +value / scale(key); }),
  "igmp.timer-unset": (ctx, _, key) => unset(ctx, key),
  "multicast.join": (ctx, [group]) => {
    const problem = engine.groupProblem(group); need(!problem, `${problem}.`);
    const s = M.services(ctx.model);
    need((s.multicast || []).length < 16 || s.multicast.includes(group), "A computer here can be in at most 16 groups.");
    if (!s.multicast?.includes(group)) s.multicast = [...(s.multicast || []), group];
  },
  "multicast.leave": (ctx, [group]) => {
    const s = M.services(ctx.model);
    need(s.multicast?.includes(group), `This computer is not a member of ${group}.`);
    s.multicast = s.multicast.filter(g => g !== group);
    if (!s.multicast.length) delete s.multicast;
  },
};

export function igmpSwitchLines(g) {
  if (!g) return [];
  const out = [...(g.off ? [] : ["ip igmp snooping"]), ...(g.vlansOff?.length ? [`no ip igmp snooping vlan ${ranges(g.vlansOff).join(",")}`] : []),
    ...(g.querier ? ["ip igmp snooping querier"] : []),
    ...Object.entries(SPELLING).filter(([key]) => g[key] !== undefined).map(([key, words]) => `ip igmp snooping ${words} ${Math.round(g[key] * scale(key))}`)];
  return out.length ? [...out, "!"] : [];
}
export const igmpHostLines = s => s.multicast?.length ? [...s.multicast.map(g => `multicast join ${g}`), "!"] : [];

// ---------------------------------------------------------------- Linux bridge settings (times in hundredths of a second)
const ATTRS = [["queryInterval", "mcast_query_interval", 100], ["queryResponseInterval", "mcast_query_response_interval", 100], ["membershipInterval", "mcast_membership_interval", 100],
  ["querierInterval", "mcast_querier_interval", 100], ["lastMemberInterval", "mcast_last_member_interval", 100], ["lastMemberCount", "mcast_last_member_count", 1],
  ["startupQueryCount", "mcast_startup_query_count", 1], ["startupQueryInterval", "mcast_startup_query_interval", 100]];
/** `mcast_snooping 1 mcast_querier N ...`: the kernel does not work the other times out from the query interval, so they are given with it. */
export function linuxSnoopingWords(g) {
  const qi = g.queryInterval ?? 125, qri = g.queryResponseInterval ?? 10;
  const derived = g.queryInterval !== undefined || g.queryResponseInterval !== undefined
    ? {membershipInterval: 2 * qi + qri, querierInterval: 2 * qi + qri / 2, startupQueryInterval: qi / 4} : {};
  const all = {...derived, ...g};
  return ["mcast_snooping 1", `mcast_querier ${g.querier ? 1 : 0}`, ...ATTRS.filter(([k]) => all[k] !== undefined).map(([k, word, unit]) => `${word} ${Math.round(all[k] * unit)}`)];
}
/** 1,2,3,7 -> ["1-3", "7"] */
const ranges = list => [...list].sort((a, b) => a - b).reduce((out, v) => { const last = out.at(-1); if (last && v === last[1] + 1) last[1] = v; else out.push([v, v]); return out; }, []).map(([a, b]) => a === b ? `${a}` : `${a}-${b}`);
/** Per-VLAN settings, for the VLANs the bridge ports carry. */
export function linuxVlanSnooping(g, vids) {
  const off = new Set(g.vlansOff || []);
  return [...ranges([...vids].filter(v => !off.has(v))).map(r => `bridge vlan global set dev br0 vid ${r} ${linuxSnoopingWords(g).join(" ")}`),
    ...ranges([...vids].filter(v => off.has(v))).map(r => `bridge vlan global set dev br0 vid ${r} mcast_snooping 0`)];
}

/** The VLANs of the running switch, each with its state, plus the ones snooping was turned off for. */
function vlansOf(ctx) {
  const state = ctx.state().igmp;
  if (!state) return null;
  return {state, rows: [...state.vlans.map(v => ({...v, snooping: true})), ...state.off.map(vlan => ({vlan, snooping: false, querier: null, routers: [], groups: {}}))].sort((a, b) => a.vlan - b.vlan)};
}
const who = q => q === "self" ? "this switch" : `heard on ${q.port} (${q.mac})`;
const noQuerier = vlan => `VLAN ${vlan} has no querier, so multicast is flooded there (ip igmp snooping querier on one switch).`;
const shown = (read) => ctx => {
  const s = vlansOf(ctx);
  return s ? read(ctx, s) : {json: {enabled: false}, text: OFF};
};

export const IGMP_SHOWS = {
  "show.igmp-snooping": shown((ctx, {state, rows}) => ({json: {enabled: true, querier: state.querier, vlans: rows}, text: [   // VLANs turned off side by side take one line
    "IGMP snooping is on." + (state.querier ? " This switch is set up as a querier." : ""),
    ...[...rows.filter(v => v.snooping).map(v => [v.vlan, !v.querier ? noQuerier(v.vlan)
      : `VLAN ${v.vlan}: querier is ${who(v.querier)}; ${Object.keys(v.groups).length} group(s) joined.`]),
    ...ranges(state.off).map(r => [parseInt(r), `VLAN${r.includes("-") ? "s" : ""} ${r}: snooping is off, multicast is flooded.`])].sort((a, b) => a[0] - b[0]).map(r => r[1])].join("\n")})),
  "show.igmp-groups": shown((ctx, {rows}) => {
    const list = rows.flatMap(v => Object.entries(v.groups).map(([group, ports]) => ({vlan: v.vlan, group, ports})));
    const flooded = rows.filter(v => v.snooping && !v.querier).map(v => noQuerier(v.vlan));
    return {json: list, text: [list.length ? ctx.table(["VLAN", "Group", "Ports"], list.map(r => [r.vlan, r.group, r.ports.join(", ")])) : "No computer has joined a group.", ...flooded].join("\n")};
  }),
  "show.igmp-mrouter": shown((ctx, {rows}) => {
    const list = rows.filter(v => v.routers.length).map(v => ({vlan: v.vlan, ports: v.routers}));
    return {json: list, text: list.length ? ctx.table(["VLAN", "Ports"], list.map(r => [r.vlan, r.ports.join(", ")])) : "No port leads to a querier or multicast router."};
  }),
  "show.igmp-querier": shown((ctx, {rows}) => {
    const list = rows.filter(v => v.snooping);
    const some = list.filter(v => v.querier);
    return {json: list.map(v => ({vlan: v.vlan, querier: v.querier})), text: [...(some.length ? [ctx.table(["VLAN", "Querier"], some.map(v => [v.vlan, who(v.querier)]))] : []),
      ...list.filter(v => !v.querier).map(v => noQuerier(v.vlan))].join("\n") || "Snooping is off in every VLAN."};
  }),
  "show.multicast": ctx => {
    const node = ctx.backend.network?.()?.nodes.get(ctx.device), saved = M.services(ctx.model).multicast || [];
    const live = [...(node?.igmpHost?.groups.values() || [])];
    const rows = [...new Set([...saved, ...live.map(g => g.group)])].map(group => ({group, interface: live.find(g => g.group === group)?.iface ?? null, received: node?.groupReceived?.[group] ?? 0}));
    return {json: rows, text: rows.length ? ctx.table(["Group", "Interface", "Datagrams received"], rows.map(r => [r.group, r.interface ?? "-", r.received])) : "This computer is in no group (multicast join ADDRESS)."};
  },
};

export const igmpTools = (backend, device) => ({
  "tools.multicast": ([group, count = 1]) => {
    let r; try { r = backend.run ? backend.run(device(), {do: "multicast", group, port: 5004, count: +count}) : null; } catch (e) { return {out: `% ${e.message}`}; }
    if (!r) return {out: "% multicast send is not available in this session."};
    if (!r.sent) return {out: "% Nothing was sent: the interface is down, or this computer's firewall blocks it."};
    return {out: `Sent ${r.sent} datagram${r.sent === 1 ? "" : "s"} to ${group}.`, changed: "actions", json: r};
  },
});
