// The commands of the small devices, the MQTT broker and Modbus (engine/src/things.js, mqtt.js, modbus.js; definitions in
// commands/iot.json).
import * as M from "./model.js";

const need = (cond, msg) => { if (!cond) throw new Error(msg); };
const services = ctx => M.services(ctx.model);
const broker = ctx => { const b = services(ctx).mqtt; need(b, "Start the broker first: mqtt broker"); return b; };
const iot = ctx => (services(ctx).iot ||= {});
const trim = ctx => { if (services(ctx).iot && !Object.keys(services(ctx).iot).length) delete services(ctx).iot; };

export const IOT_HANDLERS = {
  "mqtt.on": ctx => {
    need(!services(ctx).tcp?.[1883], "TCP port 1883 already has another service on it: turn that off first");
    services(ctx).mqtt ||= {};
  },
  "mqtt.off": ctx => { broker(ctx); delete services(ctx).mqtt; },
  "mqtt.user": (ctx, [name, password]) => { const b = broker(ctx); (b.users ||= {})[name] = password; },
  "mqtt.no-user": (ctx, [name]) => {
    const b = broker(ctx);
    need(b.users && Object.hasOwn(b.users, name), `There is no user ${name}`);
    delete b.users[name];
    if (!Object.keys(b.users).length) delete b.users;
  },
  "mqtt.rule": (ctx, [topic, is, value, send, to]) => {
    const b = broker(ctx), rule = {topic, is, value, send, to};
    need((b.rules?.length || 0) < 50, "A broker here holds at most 50 rules");
    if (!b.rules?.some(r => JSON.stringify(r) === JSON.stringify(rule))) (b.rules ||= []).push(rule);
  },
  "mqtt.no-rule": (ctx, [n]) => {
    const b = broker(ctx);
    need(b.rules?.[+n - 1], `There is no rule ${n}`);
    b.rules.splice(+n - 1, 1);
    if (!b.rules.length) delete b.rules;
  },
  "iot.set": (ctx, [value], key) => { iot(ctx)[key] = value; },
  "iot.login": (ctx, [username, password]) => { Object.assign(iot(ctx), {username, password}); },
  "iot.clear": (ctx, args, key) => {
    const settings = iot(ctx);
    for (const k of key === "login" ? ["username", "password"] : [key]) delete settings[k];
    trim(ctx);
  },
};

const onOff = v => v ? "on" : "off";
/** The state of a device as a person reads it: lines for `show device`. */
export function deviceLines(s) {
  const lines = [s.title];
  if (s.type === "lamp") lines.push(`Light: ${onOff(s.on)}`);
  if (s.type === "lock") lines.push(`Door: ${s.locked ? "locked" : "unlocked"}`);
  if (s.type === "motion") lines.push(`Movement: ${s.motion ? "yes" : "no"}`);
  if (s.type === "temperature") lines.push(`Temperature: ${s.temperature} degrees C`);
  if (s.type === "camera") lines.push(`Recording: ${onOff(s.recording)}`);
  if (s.type === "plc" || s.type === "hmi") {
    if (s.type === "hmi") lines.push(`PLC: ${s.plc || "none set (iot plc ADDRESS)"}`);
    if (s.problem) lines.push(`PLC not read: ${s.problem}`);
    const row = (label, values) => { if (values) lines.push(`${label}: ${values.map((v, i) => `${i}=${label === "Registers" ? v : onOff(v)}`).join("  ")}`); };
    row("Inputs", s.inputs); row("Outputs", s.coils); row("Registers", s.registers);
  }
  if (s.topic) lines.push(`Topic: ${s.topic}`, `Broker: ${s.broker || "none set"}${s.broker ? s.connected ? " (connected)" : ` (${s.problem})` : ""}`);
  return lines;
}

export const IOT_SHOWS = {
  "show.device": ctx => {
    const s = ctx.state().iot;
    return s ? {json: s, text: deviceLines(s).join("\n")} : {json: null, text: "The device is not running"};
  },
  "show.mqtt": ctx => {
    const config = services(ctx).mqtt;
    if (!config) return {json: null, text: "This device is not an MQTT broker"};
    const live = ctx.state().mqtt || {clients: [], topics: []};
    const rules = (config.rules || []).map((r, i) => `  ${i + 1}. when ${r.topic} ${r.is} ${r.value}, send ${r.send} to ${r.to}`);
    const text = ["MQTT broker on TCP port 1883",
      config.users ? `Users: ${Object.keys(config.users).join(", ")}` : "Users: none, so anyone who can reach the broker is let in",
      "", "Rules:", ...(rules.length ? rules : ["  none"]),
      "", "Connected clients:", ...(live.clients.length ? live.clients.map(c => `  ${c.id} (${c.address})${c.subscriptions.length ? `, listening to ${c.subscriptions.join(", ")}` : ""}`) : ["  none"]),
      "", "Last message on each topic:", ...(live.topics.length ? live.topics.map(t => `  ${t.topic}: ${t.payload}${t.retained ? " (retained)" : ""}`) : ["  none"])];
    return {json: {users: Object.keys(config.users || {}), rules: config.rules || [], ...live}, text: text.join("\n")};
  },
};

/** Configuration lines of `show running-config`. */
export function iotLines(model) {
  const {mqtt, iot: settings} = M.services(model), out = [];
  if (mqtt) {
    out.push("mqtt broker", ...Object.entries(mqtt.users || {}).map(([name, password]) => `mqtt user ${name} ${password}`),
      ...(mqtt.rules || []).map(r => `mqtt rule ${r.topic} ${r.is} ${r.value} send ${r.send} ${r.to}`));
  }
  if (settings) {
    if (settings.broker) out.push(`iot broker ${settings.broker}`);
    if (settings.username !== undefined) out.push(`iot login ${settings.username} ${settings.password ?? ""}`.trim());
    if (settings.topic) out.push(`iot topic ${settings.topic}`);
    if (settings.plc) out.push(`iot plc ${settings.plc}`);
  }
  return out.length ? [...out, "!"] : [];
}

// ---------------------------------------------------------------- the command-prompt clients
/** "-h 10.0.0.5 -t a -m "two words" -r" -> {h, t: [..], m, r: true} or a problem in words. */
export function mqttOptions(text, publishing) {
  const words = [...String(text).matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(m => m[1] ?? m[2] ?? m[3]);
  const takes = publishing ? ["-h", "-t", "-m", "-u", "-P", "-q"] : ["-h", "-t", "-u", "-P", "-q", "-C", "-W"];
  const flags = publishing ? ["-r"] : ["-v"];
  const out = {t: []};
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (flags.includes(w)) out[w[1]] = true;
    else if (takes.includes(w) && i + 1 < words.length) { const v = words[++i]; if (w === "-t") out.t.push(v); else out[w[1]] = v; }
    else return {problem: takes.includes(w) ? `${w} needs a value after it` : `${w} is not an option here`};
  }
  if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(out.h || "")) return {problem: "Give the broker's IP address with -h"};
  if (!out.t.length || (publishing && out.t.length > 1)) return {problem: "Give a topic with -t"};
  if (publishing && out.m === undefined) return {problem: "Give the message with -m"};
  if (out.q !== undefined && !["0", "1"].includes(out.q)) return {problem: "-q is 0 or 1 here"};
  for (const k of ["C", "W"]) if (out[k] !== undefined && !/^[1-9]\d{0,2}$/.test(out[k])) return {problem: `-${k} is a whole number from 1 to 999`};
  return out;
}

/** The session handlers: `send(action)` runs it on the live network from this device. */
export function iotTools(send) {
  const login = o => o.u === undefined ? {} : {username: o.u, password: o.P ?? ""};
  const run = (action, text) => {
    const r = send(action);
    if (!r) return {out: "% That is not available in this session."};
    return {out: text(r), changed: "actions", json: r};
  };
  const modbus = (action, text) => run({do: "modbus", ...action}, r => r.ok ? text(r) : `Modbus ${action.dst}: ${r.error}`);
  return {
    "tools.mqtt-pub": ([line]) => {
      const o = mqttOptions(line, true);
      if (o.problem) return {out: `% ${o.problem}`};
      return run({do: "mqttPublish", broker: o.h, topic: o.t[0], message: o.m, qos: +(o.q || 0), retain: !!o.r, ...login(o)},
        r => r.ok ? "" : `Error: ${r.error}`);
    },
    "tools.mqtt-sub": ([line]) => {
      const o = mqttOptions(line, false);
      if (o.problem) return {out: `% ${o.problem}`};
      const seconds = +(o.W || 5);
      return run({do: "mqttSubscribe", broker: o.h, topics: o.t, qos: +(o.q || 0), seconds, ...(o.C ? {count: +o.C} : {}), ...login(o)}, r => [
        ...(r.messages || []).map(m => o.v ? `${m.topic} ${m.payload}` : m.payload),
        ...(r.ok ? [`(listened for ${o.C && r.messages.length >= +o.C ? "the messages asked for" : `${seconds} seconds`})`] : [`Error: ${r.error}`])].join("\n"));
    },
    "tools.modbus-read": ([dst, address, count = "1"], table) => modbus({dst, op: "read", table, address: +address, count: +count},
      r => r.values.map((v, i) => `${table === "registers" ? "register" : table === "coils" ? "coil" : "input"} ${+address + i}: ${table === "registers" ? v : onOff(v)}`).join("\n")),
    "tools.modbus-coil": ([dst, address], state) => modbus({dst, op: "write", table: "coils", address: +address, values: [state === "on" ? 1 : 0]}, () => `coil ${address} is now ${state}`),
    "tools.modbus-register": ([dst, address, list]) => {
      const values = String(list).trim().split(/\s+/);
      if (!values.every(v => /^\d{1,5}$/.test(v) && +v <= 65535)) return {out: "% Registers hold whole numbers from 0 to 65535"};
      return modbus({dst, op: "write", table: "registers", address: +address, values: values.map(Number)},
        () => `register${values.length > 1 ? "s" : ""} ${address}${values.length > 1 ? ` to ${+address + values.length - 1}` : ""} written`);
    },
    "tools.device-command": (args, word) => act({command: word}),
    "tools.device-motion": () => act({motion: true}),
    "tools.device-temperature": ([t]) => act({temperature: +t}),
    "tools.device-input": ([n], v) => act({input: +n, value: v === "on"}),
    "tools.device-output": ([n], v) => act({write: {table: "coils", address: +n, value: v === "on" ? 1 : 0}}),
    "tools.device-register": ([n, v]) => act({write: {table: "registers", address: +n, value: +v}}),
  };
  function act(what) {
    return run({do: "device", ...what}, r => r.ok ? deviceLines(r).join("\n") : `% ${r.error}`);
  }
}
