// What a project may say about modems, PPPoE and PPP authentication (docs/spec-format.md). Messages are for the person editing the project.
import {MODEM_TYPES} from "./wan-line.js";
import {parseRate} from "./link.js";

const isObj = x => x !== null && typeof x === "object" && !Array.isArray(x);
const word = (v, max = 64) => typeof v === "string" && v.length >= 1 && v.length <= max && /^[!-~]+$/.test(v);
const isIp = s => typeof s === "string" && /^(\d{1,3}\.){3}\d{1,3}$/.test(s) && s.split(".").every(o => +o <= 255);
const only = (o, keys) => Object.keys(o).filter(k => !keys.includes(k));
export const DIALER_NAME = /^Dialer([0-9]{1,3})$/;

export function modemProblems(n) {
  const out = [], m = n.modem, bad = (key, message) => out.push({key, message});
  if (n.kind !== "modem") return [{key: "", message: "only a modem has modem settings"}];
  if (!isObj(m)) return [{key: "", message: "modem settings are {down, up, delay, telephone, filter}"}];
  for (const k of only(m, ["down", "up", "delay", "telephone", "filter"])) bad(k, `unknown modem setting "${k}"`);
  for (const k of ["down", "up"]) if (m[k] !== undefined) {
    let rate = NaN; try { rate = parseRate(m[k]); } catch { /* reported below */ }
    const max = MODEM_TYPES[n.model]?.max[k];
    if (!(rate >= 8000)) bad(k, "a speed is at least 8 kbit, written like \"20mbit\"");
    else if (max && rate > max) bad(k, `this kind of line cannot go faster than ${max / 1e6} Mb/s ${k}`);
  }
  if (m.delay !== undefined && !(typeof m.delay === "number" && m.delay >= 0 && m.delay <= 2000)) bad("delay", "delay is 0 to 2000 milliseconds");
  for (const k of ["telephone", "filter"]) if (m[k] !== undefined) {
    if (typeof m[k] !== "boolean") bad(k, `${k} is true or false`);
    else if (n.model !== "DSL-MODEM") bad(k, "only a DSL modem shares its line with a telephone");
  }
  return out;
}

export function wanProblems(n) {
  const out = [], bad = (key, message) => out.push({key, message});
  if (n.kind !== "router") return out;
  if (n.pppoeClient !== undefined && !(isObj(n.pppoeClient) && Object.values(n.pppoeClient).every(v => Number.isInteger(v) && v >= 0 && v <= 255)))
    bad("pppoeClient", "pppoeClient maps an Ethernet port to its dialer pool number (0 when it has none yet)");
  if (n.dialers !== undefined) {
    if (!isObj(n.dialers)) bad("dialers", "dialers maps a dialer interface name to its settings");
    else for (const [name, d] of Object.entries(n.dialers)) {
      const key = `dialers.${name}`;
      if (!DIALER_NAME.test(name)) bad(key, "a dialer interface is named like Dialer1");
      if (!isObj(d)) { bad(key, "enter the dialer's settings"); continue; }
      for (const k of only(d, ["pool", "ppp", "mtu", "chap", "pap"])) bad(`${key}.${k}`, `unknown dialer setting "${k}"`);
      if (d.pool !== undefined && !(Number.isInteger(d.pool) && d.pool >= 1 && d.pool <= 255)) bad(`${key}.pool`, "a dialer pool is 1 to 255");
      if (d.ppp !== undefined && typeof d.ppp !== "boolean") bad(`${key}.ppp`, "ppp is true or false");
      if (d.mtu !== undefined && !(Number.isInteger(d.mtu) && d.mtu >= 576 && d.mtu <= 1500)) bad(`${key}.mtu`, "the MTU is 576 to 1500");
      if (d.chap !== undefined && !(isObj(d.chap) && !only(d.chap, ["hostname", "password"]).length && ["hostname", "password"].every(k => d.chap[k] === undefined || word(d.chap[k]))))
        bad(`${key}.chap`, "CHAP takes a name and a password without spaces");
      if (d.pap !== undefined && !(isObj(d.pap) && !only(d.pap, ["username", "password"]).length && word(d.pap.username) && word(d.pap.password)))
        bad(`${key}.pap`, "PAP takes a name and a password without spaces");
    }
  }
  if (n.pppoeServer !== undefined) {
    if (!isObj(n.pppoeServer)) bad("pppoeServer", "pppoeServer maps an Ethernet port to its settings");
    else for (const [port, c] of Object.entries(n.pppoeServer)) {
      const key = `pppoeServer.${port}`;
      if (!isObj(c)) { bad(key, "enter the server's address and pool"); continue; }
      for (const k of only(c, ["address", "pool", "auth", "users"])) bad(`${key}.${k}`, `unknown setting "${k}"`);
      if (!isIp(c.address)) bad(`${key}.address`, "enter the provider's own IPv4 address for these sessions");
      if (!(Array.isArray(c.pool) && c.pool.length === 2 && c.pool.every(isIp))) bad(`${key}.pool`, "enter the first and last address to give out");
      if (c.auth !== undefined && !["chap", "pap"].includes(c.auth)) bad(`${key}.auth`, "authentication is chap or pap");
      if (c.users !== undefined && !(isObj(c.users) && Object.entries(c.users).every(([u, p]) => word(u) && word(p)))) bad(`${key}.users`, "each account is a name and a password without spaces");
    }
  }
  if (n.ppp !== undefined) {
    if (!isObj(n.ppp)) bad("ppp", "ppp maps a serial port to its authentication settings");
    else for (const [port, c] of Object.entries(n.ppp)) {
      const key = `ppp.${port}`;
      if (!isObj(c)) { bad(key, "enter the authentication settings"); continue; }
      for (const k of only(c, ["authentication", "chap", "pap", "peers"])) bad(`${key}.${k}`, `unknown setting "${k}"`);
      if (c.authentication !== undefined && !["chap", "pap"].includes(c.authentication)) bad(`${key}.authentication`, "authentication is chap or pap");
      if (c.chap !== undefined && !(isObj(c.chap) && ["hostname", "password"].every(k => c.chap[k] === undefined || word(c.chap[k])))) bad(`${key}.chap`, "CHAP takes a name and a password without spaces");
      if (c.pap !== undefined && !(isObj(c.pap) && word(c.pap.username) && word(c.pap.password))) bad(`${key}.pap`, "PAP takes a name and a password without spaces");
      if (c.peers !== undefined && !(isObj(c.peers) && Object.entries(c.peers).every(([u, p]) => word(u) && word(p)))) bad(`${key}.peers`, "each account is a name and a password without spaces");
    }
  }
  return out;
}
