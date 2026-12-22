// AAA settings (management.aaa, radius, tacacs, privileges): what they may hold and which method list a line uses. The exchanges are in aaa.js.
const object = v => v !== null && typeof v === "object" && !Array.isArray(v);
const integer = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const ipv4 = v => typeof v === "string" && /^(\d{1,3}\.){3}\d{1,3}$/.test(v) && v.split(".").every(n => +n <= 255);
const word = v => typeof v === "string" && /^[A-Za-z0-9][\w.-]*$/.test(v);
const key = v => typeof v === "string" && /^[!-~]{1,128}$/.test(v);
const fields = (checks, required = []) => v => object(v) && required.every(k => v[k] !== undefined) &&
  Object.entries(v).every(([k, x]) => Object.hasOwn(checks, k) && checks[k](x));
const named = check => v => object(v) && Object.entries(v).every(([k, x]) => word(k) && check(x));

export const LOGIN_METHODS = ["radius", "tacacs+", "local", "enable", "line", "none"];
const listOf = allowed => v => Array.isArray(v) && v.length > 0 && v.length <= 4 && v.every(m => allowed.includes(m));
const loginList = listOf(LOGIN_METHODS);
export const EXEC_METHODS = ["radius", "tacacs+", "local", "if-authenticated", "none"];
export const ACCOUNTING_METHODS = ["radius", "tacacs+"];

const shared = {key, timeout: v => integer(v, 1, 1000)};
const radiusServer = fields({...shared, name: word, address: ipv4, authPort: v => integer(v, 1, 65535), acctPort: v => integer(v, 1, 65535),
  retransmit: v => integer(v, 0, 100), oneLine: v => v === true}, ["name"]);
const tacacsServer = fields({...shared, name: word, address: ipv4, port: v => integer(v, 1, 65535), oneLine: v => v === true}, ["name"]);
const servers = check => v => Array.isArray(v) && v.length <= 8 && v.every(check);

export const AAA_SETTINGS = {
  aaa: fields({newModel: v => v === true, local: v => v === true, login: named(loginList), enable: loginList, console: v => v === true, dot1x: fields({default: listOf(["radius"])}, ["default"]),
    exec: named(listOf(EXEC_METHODS)), acct: fields({default: fields({when: v => ["start-stop", "stop-only"].includes(v), methods: listOf(ACCOUNTING_METHODS)}, ["when", "methods"])})}, ["newModel"]),
  radius: fields({...shared, retransmit: v => integer(v, 0, 100), source: v => typeof v === "string" && !!v, servers: servers(radiusServer)}),
  tacacs: fields({...shared, source: v => typeof v === "string" && !!v, servers: servers(tacacsServer)}),
  privileges: named(v => integer(v, 0, 15)),
};

/** The method list a login on this line uses, or null without `aaa new-model`. A list that was named but never defined is empty: nobody gets in.
 *  Without a default list, remote lines use the local accounts and the console asks nothing. */
export function loginMethods(m, line = "console") {
  const aaa = m?.aaa;
  if (!aaa?.newModel) return null;
  const name = m[line]?.authList ?? "default";
  const list = aaa.login?.[name] ?? (name === "default" && aaa.local ? ["local"] : null);
  if (list) return list;
  return name === "default" ? [line === "console" ? "none" : "local"] : [];
}
/** What the prompt asks for first: "username", "password" (line or enable password only) or "none". */
export function loginPrompt(m, line) {
  const list = loginMethods(m, line);
  if (list[0] === "none") return "none";
  return list.length && list.every(x => x === "enable" || x === "line" || x === "none") ? "password" : "username";
}
