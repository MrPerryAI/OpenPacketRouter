// Layer 2 security and EtherChannel views: show etherchannel summary, show lacp neighbor (and, below, DHCP snooping bindings, dynamic ARP
// inspection and IP source guard).
//
// show etherchannel summary flags (what the engine can say): channel S = Layer 2, U = in use (at least one member bundled), D = down;
// member P = bundled (collecting and distributing), D = down (no link), w = waiting for the aggregator (about 2 s after the partner is heard),
// s = suspended: the link is up but the member is not bundled (no partner heard, a passive partner on a passive port, or standby) and carries
// nothing. Not modelled: I (stand-alone: a member that does not bundle keeps working as an ordinary port), H (hot standby), R (Layer 3 channel).
import * as M from "./model.js";
import {models} from "./engine-modules.js";

const pad = (s, n) => String(s ?? "").padEnd(n);
const table = (head, rows) => {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map(r => String(r[i] ?? "").length)) + 2);
  return [head.map((h, i) => pad(h, w[i])).join("").trimEnd(), ...rows.map(r => r.map((c, i) => pad(c, w[i])).join("").trimEnd())].join("\n");
};
const short = n => models.shortName(n);
const ACT = 1, TIMEOUT = 2;
const memberFlag = m => !m.up ? "D" : m.aggregated ? "P" : m.mux === "waiting" ? "w" : "s";
const poNumber = name => name.replace(/^Po/, "");
const hex = n => "0x" + n.toString(16).toUpperCase();
const mac3 = mac => { const h = mac.replace(/:/g, ""); return `${h.slice(0, 4)}.${h.slice(4, 8)}.${h.slice(8, 12)}`; };

export const L2SEC_SHOWS = {
  "show.etherchannel": ctx => {
    const ch = ctx.state().lacp || [];
    if (!ch.length) return {json: [], text: "No port-channels on this switch (channel-group N mode active on two or more ports makes one)"};
    const rows = ch.map(c => {
      const flags = c.members.some(m => m.up && m.aggregated) ? "SU" : "SD";
      return [poNumber(c.name), `${c.name}(${flags})`, "LACP", c.mode ?? "active", c.rate, c.members.map(m => `${short(m.port)}(${memberFlag(m)})`).join(" ")];
    });
    const json = ch.map(c => ({...c, group: +poNumber(c.name), layer: 2, inUse: c.members.some(m => m.up && m.aggregated), members: c.members.map(m => ({...m, flag: memberFlag(m)}))}));
    return {json, text: ["Flags (port-channel): S Layer 2, U in use, D down", "Flags (member): P bundled, w waiting to be bundled, s suspended (link up, not bundled, carries nothing), D down",
      `Port-channels in use: ${json.filter(c => c.inUse).length} of ${ch.length}`, "", table(["Group", "Port-channel", "Protocol", "Mode", "Rate", "Ports"], rows)].join("\n")};
  },
  "show.lacp-neighbor": ctx => {
    const ch = ctx.state().lacp || [];
    if (!ch.length) return {json: [], text: "No port-channels on this switch"};
    const out = [], json = [];
    for (const c of ch) {
      out.push(`Channel group ${poNumber(c.name)} (${c.name}), this end ${c.mode ?? "active"}, rate ${c.rate}, system ${mac3(c.mac)}`);
      const rows = c.members.map(m => {
        const p = m.partner, heard = m.heardAgo !== null && p.sys !== "00:00:00:00:00:00";
        json.push({channel: c.name, port: m.port, heard, partner: heard ? {system: p.sys, systemPriority: p.sysPrio, key: p.key, port: p.port, portPriority: p.portPrio, state: p.state, active: !!(p.state & ACT), fast: !!(p.state & TIMEOUT)} : null, ageSeconds: heard ? m.heardAgo : null});
        return heard ? [short(m.port), `${p.state & TIMEOUT ? "F" : "S"}${p.state & ACT ? "A" : "P"}`, p.portPrio, mac3(p.sys), `${Math.floor(m.heardAgo)}s`, hex(p.key), hex(p.port), hex(p.state)]
          : [short(m.port), "-", "-", "(no partner heard)", "-", "-", "-", "-"];
      });
      out.push(table(["Port", "Flags", "Port priority", "Partner system", "Age", "Key", "Port number", "State"], rows), "", "Flags: S partner sends slowly (30 s), F fast (1 s); A partner active, P passive");
    }
    return {json, text: out.join("\n")};
  },
};
