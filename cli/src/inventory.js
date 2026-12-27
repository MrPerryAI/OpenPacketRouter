// show version, show flash, dir and show inventory: what the device is, what it holds and how long it has been up.
// Teaching model: the facts are real where this build has them (device model, ports, startup-config size, uptime of the
// simulated device since it started or was reloaded) and are plainly marked where the build has no such thing (an
// operating-system image file, a changeable configuration register).
import * as M from "./model.js";
import {models, files as storage} from "./engine-modules.js";

const SIM_FLASH_BYTES = storage.FLASH_CAPACITY;
/** A router's configuration register as `show version` gives it: the value it started with, and the one set for the next start.
 *  Other devices have none to change and keep the usual value. */
function registerOf(ctx) {
  if (ctx.kind !== "router") return {value: "0x2102", next: null};
  const next = ctx.backend.register?.(ctx.device) ?? "0x2102", value = ctx.backend.bootState?.(ctx.device).register ?? next;
  return {value, next: next === value ? null : next};
}

// Hosted simulations use their own clock. Standalone sessions use the backend clock.
const boots = new WeakMap();
export const markBoot = (backend, device) => { (boots.get(backend) || boots.set(backend, new Map()).get(backend)).set(device, backend.now ? backend.now() : Date.now()); };
const uptimeSeconds = (backend, device) => {
  const live = backend.uptime?.(device);
  if (live != null) return live;
  const now = backend.now ? backend.now() : Date.now(), map = boots.get(backend) || boots.set(backend, new Map()).get(backend);
  if (!map.has(device)) map.set(device, backend.startedAt ?? now);
  return Math.max(0, Math.floor((now - map.get(device)) / 1000));
};
export function uptimeText(sec) {
  const parts = [[Math.floor(sec / 86400), "day"], [Math.floor(sec % 86400 / 3600), "hour"], [Math.floor(sec % 3600 / 60), "minute"], [sec % 60, "second"]]
    .filter(([n]) => n > 0).slice(0, 3).map(([n, w]) => `${n} ${w}${n === 1 ? "" : "s"}`);
  return parts.join(", ") || "0 seconds";
}

const platformOf = ctx => {
  const hw = M.services(ctx.model).hardware, def = hw && models.MODELS[hw.model];
  return {model: hw?.model ?? null, title: def?.title ?? `Generic ${ctx.kind}`, fixed: !!def};
};
/** [{type, count}] of the interface families of the device, in port order. */
const families = ctx => {
  const out = new Map();
  for (const p of ctx.ports().filter(n => !/^(vlan\d+|Po\d+|lo\d*)$/i.test(n))) {
    const type = /^([A-Za-z]+)/.exec(p)?.[1] ?? "Ethernet";
    out.set(type, (out.get(type) || 0) + 1);
  }
  return [...out].map(([type, count]) => ({type, count}));
};
const startupFile = ctx => {
  const s = ctx.backend.showStartup?.(ctx.device);
  return s && s.json !== null && s.json !== undefined ? {name: "startup-config", bytes: new TextEncoder().encode(String(s.text)).length} : null;
};

export const INVENTORY_SHOWS = {
  "show.version": ctx => {
    const register = registerOf(ctx), p = platformOf(ctx), up = uptimeSeconds(ctx.backend, ctx.device), fam = families(ctx), startup = startupFile(ctx);
    const json = {software: "OpenPacketRouter CLI", license: "Apache-2.0", backend: ctx.backend.name, hostname: ctx.device, kind: ctx.kind,
      platform: p.title, model: p.model, uptimeSeconds: up, image: null, configRegister: register.value, interfaces: fam,
      flashBytes: SIM_FLASH_BYTES, startupConfigBytes: startup?.bytes ?? null};
    const text = [
      "OpenPacketRouter CLI (Apache-2.0), a teaching simulator",
      `Platform: ${p.title}${p.fixed ? ` (model ${p.model}, fixed ports)` : ""}, a ${ctx.kind}, on the ${ctx.backend.name} backend`,
      `${ctx.device} uptime is ${uptimeText(up)}`,
      "System image: none (flash images are practice files)",
      ...fam.map(f => `${f.count} ${f.type} interface${f.count === 1 ? "" : "s"}`),
      `${startup ? `${startup.bytes} bytes` : "No"} startup-config in NVRAM; ${Math.round(SIM_FLASH_BYTES / 1048576)} MB of simulated flash`,
      `Configuration register is ${register.value}${register.next ? ` (will be ${register.next} at next reload)` : ""}`,
    ].join("\n");
    return {json, text};
  },
  "show.flash": (ctx, values, where = "flash") => {
    const startup = startupFile(ctx);
    const files = where === "nvram" ? (startup ? [startup] : []) : Object.entries(ctx.backend.flashFiles?.(ctx.device) || storage.flashFiles({kind: ctx.kind, model: platformOf(ctx).model})).map(([name, file]) => ({name, bytes: storage.fileSize(file)}));
    if (where === "flash" && ctx.kind === "switch") for (const name of ctx.backend.configFiles?.(ctx.device) || []) if (["config.text", "config.old", "vlan.dat"].includes(name)) files.unshift({name, bytes: name === "config.text" ? startup?.bytes ?? 0 : name === "vlan.dat" ? 1048 : 0});
    const total = where === "nvram" ? 256 * 1024 : SIM_FLASH_BYTES, used = files.reduce((n, f) => n + f.bytes, 0);
    const json = {filesystem: `${where}:`, files, totalBytes: total, freeBytes: total - used};
    const rows = files.map((f, i) => `  ${String(i + 1).padStart(2)}  ${String(f.bytes).padStart(10)}  ${f.name}`);
    return {json, text: [`Files in ${where}:`, ...(rows.length ? rows : ["  (no files)"]),
      `${total} bytes total (${total - used} bytes free)`].join("\n")};
  },
  "show.inventory": ctx => {
    const p = platformOf(ctx), items = [{name: `Chassis ${ctx.device}`, description: p.title + (p.fixed ? ` (model ${p.model})` : ""), pid: p.model ?? `OPR-${ctx.kind.toUpperCase()}`, serial: "SIMULATED"}];
    const def = platformOf(ctx).fixed && models.MODELS[p.model];
    if (def) for (const g of models.portGroups(p.model, M.services(ctx.model).hardware.modules)) {
      const first = g.first ?? 1, last = first + g.count - 1;
      items.push({name: `Ports ${g.type}${g.prefix}${first}${g.count > 1 ? `-${last}` : ""}`, description: `${g.count} ${g.media === "fiber" ? "fiber (SFP)" : g.media === "serial" ? "serial WAN" : "copper Ethernet"} port${g.count === 1 ? "" : "s"}${g.speed ? ` rated ${g.speed} Mb/s` : ""}`, pid: g.card ? models.moduleName(p.model, g.card) : g.media, serial: ""});
    }
    return {json: items, text: items.map(i => `NAME: "${i.name}", DESCR: "${i.description}"\nPID: ${i.pid}${i.serial ? `, SN: ${i.serial}` : ""}`).join("\n\n")};
  },
};
