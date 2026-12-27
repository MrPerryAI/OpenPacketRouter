// Power over Ethernet commands (the behaviour is engine/src/poe.js).
//   power inline auto [max MILLIWATTS] | static [max MILLIWATTS] | never, no power inline     on an access port of a PoE switch
//   show power inline [IF]                                                                     the switch's budget and each port
//   power adapter / no power adapter                                                           plug in or unplug a phone's or access point's own supply
import * as M from "./model.js";
import {models, poe} from "./engine-modules.js";

const need = (cond, msg) => { if (!cond) throw new Error(msg); };
const KEY = "openpacketrouter:poe";
const supplying = model => poe.poePorts(M.services(model).hardware?.model);
const noPower = "This switch supplies no power over Ethernet, but S8-PoE, S24-PoE and L3-24-PoE do.";
const port = ctx => {
  need(supplying(ctx.model).length, noPower);
  need(ctx.s.iface, "No interface selected");
  need(supplying(ctx.model).includes(ctx.s.iface), `${ctx.s.iface} does not supply power`);
  return M.iface(ctx.model, ctx.s.iface);
};
/** Static power is set aside at once, so say so when the budget cannot hold it (asking for less than before always can). The other static
 *  ports count as configured (several may be changing at once), the rest by what they draw now. The setting is kept either way. */
function overBudget(ctx, amount, was) {
  const live = ctx.state().poe;
  if (!live || (was?.mode === "static" && amount <= (was.max ?? poe.PORT_MAX))) return;
  const used = live.ports.reduce((sum, p) => {
    if (p.port === ctx.s.iface) return sum;
    const other = M.iface(ctx.model, p.port)?.[KEY];
    return sum + (other?.mode === "static" ? other.max ?? poe.PORT_MAX : p.mode === "static" ? 0 : p.watts * 1000);
  }, 0);
  const left = Math.max(0, live.budget * 1000 - used), w = mw => `${(mw / 1000).toFixed(1)} W`;
  if (amount > left) return {out: `${models.shortName(ctx.s.iface)} gets no power: the power budget has ${w(left)} left and static power needs ${w(amount)}.`};
}
const set = (ctx, mode, max) => {
  const i = port(ctx);
  if (max === poe.PORT_MAX) max = undefined;
  const note = mode === "static" ? overBudget(ctx, max === undefined ? poe.PORT_MAX : +max, i[KEY]) : undefined;
  if (mode === "auto" && max === undefined) delete i[KEY];
  else i[KEY] = {mode, ...(max === undefined ? {} : {max: +max})};
  return note;
};

export const POE_HANDLERS = {
  "poe.set": (ctx, [max], mode) => set(ctx, mode, max === undefined ? undefined : +max),
  "poe.default": ctx => set(ctx, "auto"),
  "poe.adapter": ctx => { M.services(ctx.model).powerAdapter = true; },
  "poe.no-adapter": ctx => { M.services(ctx.model).powerAdapter = false; },
};

/** The lines of one interface for running-config. */
export const poeLines = ifc => {
  const c = ifc[KEY];
  return c ? [` power inline ${c.mode}${c.max === undefined ? "" : ` max ${c.max}`}`] : [];
};
export const adapterLines = model => {
  const own = M.services(model).powerAdapter;
  return own === undefined ? [] : [own ? "power adapter" : "no power adapter", "!"];
};

const table = rows => {
  const w = rows[0].map((h, i) => Math.max(...rows.map(r => String(r[i]).length)) + 2);
  return rows.map(r => r.map((c, i) => String(c).padEnd(w[i])).join("").trimEnd()).join("\n");
};

export const POE_SHOWS = {
  "show.power-inline": (ctx, [name]) => {
    const live = ctx.state().poe;
    if (!live) return {json: null, text: "% " + noPower};
    const ports = name ? live.ports.filter(p => p.port === name) : live.ports;
    if (name && !ports.length) return {json: null, text: `% ${name} does not supply power`};
    const rows = [["Port", "Setting", "Power", "Watts", "Device", "Class", "Max"],
      ...ports.map(p => [models.shortName(p.port), p.mode, p.status, p.watts.toFixed(1), p.device ?? "-", p.class ?? "-", p.max.toFixed(1)])];
    return {json: {...live, ports}, text: [`Available ${live.budget.toFixed(1)} W, used ${live.used.toFixed(1)} W, remaining ${live.remaining.toFixed(1)} W`, "", table(rows),
      ...ports.filter(p => p.reason).map(p => `${models.shortName(p.port)}: ${p.reason}`)].join("\n")};
  },
};
