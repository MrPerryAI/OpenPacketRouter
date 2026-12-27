// The further IPv4 addresses of an interface (spec key `secondary`): what the Studio shows and the commands its form sends.
import {intToIp, maskOf} from "../../engine/src/addr.js";

export const furtherOf = (n, iface) => n.secondary?.[iface] || [];
export const takesFurther = (n, iface) => (n.kind === "router" || n.kind === "switch") && !/^(Loopback|Tunnel|Dialer)/i.test(iface);
/** The interface's addresses as one line of text, the first one first. */
export const addressText = (n, iface, first = n.ifaces?.[iface]) => [first, ...furtherOf(n, iface)].filter(Boolean).join(", ");

/** The command for an emptied address field. With further addresses it names the first one: the device then says what to remove before,
 *  instead of dropping them all. */
export function withoutAddress(n, iface) {
  const first = n.ifaces?.[iface];
  if (!furtherOf(n, iface).length || !/^\d/.test(first || "")) return "no ip address";
  const [ip, prefix] = first.split("/");
  return `no ip address ${ip} ${intToIp(maskOf(+prefix))}`;
}

/** The command that adds (or removes) the further address typed as address/prefix, or what is wrong with the text. */
export function furtherCommand(text, remove = false) {
  const m = /^((?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d))\/(3[0-2]|[12]?\d)$/.exec(text.trim());
  if (!m) return {problem: "Give the address with its prefix, like 10.0.1.1/24."};
  return {command: `${remove ? "no " : ""}ip address ${m[1]} ${intToIp(maskOf(+m[2]))} secondary`};
}
