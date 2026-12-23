// The Web Browser's name lookup, asked of the computer through its own `nslookup` (the engine's DNS exchange).
import {cliSupports, runCli} from "./store.js";

/** {ip} for a host name that has an IPv4 address, else {error} to show. */
export function resolveForBrowser(name, host) {
  if (!cliSupports(name, "nslookup")) return {error: "This computer cannot look up names. Use an address, like http://10.0.0.2/."};
  const out = runCli(name, `nslookup ${host} | json`).output;
  let answer = null;
  try { answer = JSON.parse(out.slice(out.indexOf("{"), out.lastIndexOf("}") + 1)); } catch { /* not a name the computer can ask for */ }
  if (!answer?.ok) return {error: `Could not resolve ${host}: ${answer?.error ?? "no answer"}`};
  return answer.address.includes(":") ? {error: `${host} has an IPv6 address; web pages over IPv6 are not simulated.`} : {ip: answer.address};
}
