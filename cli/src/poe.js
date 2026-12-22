// Power over Ethernet commands (the behaviour is engine/src/poe.js).
//   power inline auto [max MILLIWATTS] | static [max MILLIWATTS] | never, no power inline     on an access port of a PoE switch
//   show power inline [IF]                                                                     the switch's budget and each port
//   power adapter / no power adapter                                                           plug in or unplug a phone's or access point's own supply
import * as M from "./model.js";
import {models, poe} from "./engine-modules.js";

const need = (cond, msg) => { if (!cond) throw new Error(msg); };
const KEY = "openpacketrouter:poe";
const supplying = model => poe.poePorts(M.services(model).hardware?.model);
const port = ctx => {
  need(ctx.s.iface, "No interface selected");
  need(supplying(ctx.model).includes(ctx.s.iface), `${ctx.s.iface} does not supply power`);
  return M.iface(ctx.model, ctx.s.iface);
};
const set = (ctx, mode, max) => {
  const i = port(ctx);
  if (max === poe.PORT_MAX) max = undefined;
  if (mode === "auto" && max === undefined) delete i[KEY];
  else i[KEY] = {mode, ...(max === undefined ? {} : {max: +max})};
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
    if (!live) return {json: null, text: "% This switch cannot supply power"};
    const ports = name ? live.ports.filter(p => p.port === name) : live.ports;
    if (name && !ports.length) return {json: null, text: `% ${name} does not supply power`};
    const rows = [["Port", "Setting", "Power", "Watts", "Device", "Class", "Max"],
      ...ports.map(p => [models.shortName(p.port), p.mode, p.status, p.watts.toFixed(1), p.device ?? "-", p.class ?? "-", p.max.toFixed(1)])];
    return {json: {...live, ports}, text: [`Available ${live.budget.toFixed(1)} W, used ${live.used.toFixed(1)} W, remaining ${live.remaining.toFixed(1)} W`, "", table(rows),
      ...ports.filter(p => p.reason).map(p => `${models.shortName(p.port)}: ${p.reason}`)].join("\n")};
  },
};
