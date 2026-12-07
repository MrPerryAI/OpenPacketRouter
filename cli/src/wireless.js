import * as M from "./model.js";

const settings = ctx => M.services(ctx.model);
function wlan(ctx) {
  const ap = settings(ctx).wlan;
  if (!ap) throw new Error("Set the SSID with wlan ssid first.");
  return ap;
}

export const WIRELESS_HANDLERS = {
  "wlan.ssid": (ctx, [ssid]) => { settings(ctx).wlan = {...(settings(ctx).wlan || {channel: 1, security: "open"}), ssid}; },
  "wlan.no-ssid": ctx => { delete settings(ctx).wlan; },
  "wlan.default-channel": ctx => { wlan(ctx).channel = 1; },
  "wlan.channel": (ctx, [channel]) => { wlan(ctx).channel = channel; },
  "wlan.security": (ctx, [passphrase]) => { wlan(ctx).security = passphrase === undefined ? "open" : {wpa2psk: passphrase}; },
  "wlan.vlan": (ctx, [vlan]) => { wlan(ctx).vlan = vlan; },
  "wlan.no-vlan": ctx => { delete wlan(ctx).vlan; },
  "wlan.hidden": (ctx, args, mode) => { wlan(ctx).hidden = mode === "on"; },
  "wireless.range": (ctx, [range]) => { settings(ctx).range = range; },
  "wireless.no-range": ctx => { delete settings(ctx).range; },
  "wireless.no-position": ctx => { delete settings(ctx).pos; },
  "wireless.position": (ctx, pos) => { settings(ctx).pos = pos; },
  "wifi.ssid": (ctx, [ssid, psk]) => { settings(ctx).wifi = {ssid, ...(psk === undefined ? {} : {psk})}; },
  "wifi.disconnect": ctx => { settings(ctx).wifi = {}; },
};

export const wirelessWord = value => /^[!-~]+$/.test(value) && !/["\\|?]/.test(value) ? value : JSON.stringify(value);

export function wirelessLines(model) {
  const {wlan, wifi, range, pos} = M.services(model);
  const lines = [];
  if (wlan) {
    lines.push(`wlan ssid ${wirelessWord(wlan.ssid)}`, `wlan channel ${wlan.channel}`,
      wlan.security === "open" ? "wlan security open" : `wlan security wpa2-psk ${wirelessWord(wlan.security.wpa2psk)}`);
    if (wlan.vlan !== undefined) lines.push(`wlan vlan ${wlan.vlan}`);
    if (wlan.hidden !== undefined) lines.push(wlan.hidden ? "wlan hidden" : "no wlan hidden");
  }
  if (wifi) lines.push(wifi.ssid !== undefined ? `wifi ssid ${wirelessWord(wifi.ssid)}${wifi.psk === undefined ? "" : " psk " + wirelessWord(wifi.psk)}` : "wifi disconnect");
  if (range !== undefined) lines.push(`${wifi || ["WPC", "WLAPTOP"].includes(M.services(model).hardware?.model) ? "wifi" : "wlan"} range ${range}`);
  if (pos) lines.push(`wireless position ${pos.join(" ")}`);
  return lines.length ? [...lines, "!"] : [];
}

const property = (name, value) => value == null ? null : `${name.padEnd(12)} ${value}`;
const describe = ({ssid, state, channel, bssid, security, range, vlan, hidden}) => [
  property("State", state), property("SSID", ssid), property("Channel", channel), property("BSSID", bssid),
  property("Security", security), property("Range", range == null ? null : `${range} m`),
  property("VLAN", vlan), property("Hidden", hidden == null ? null : hidden ? "yes" : "no"),
].filter(Boolean).join("\n");

export const WIRELESS_SHOWS = {
  "show.wlan": ctx => {
    const json = ctx.state().wlan || null;
    return {json, text: json ? describe(json) : "No access point configured."};
  },
  "show.wlan-clients": ctx => {
    const json = ctx.state().wlanClients || [];
    return {json, text: json.length ? json.map(client => `${client.node}  ${client.mac}  ${client.state}`).join("\n") : "No associated stations."};
  },
  "show.wifi": ctx => {
    const json = ctx.state().wifi || null;
    return {json, text: json ? describe(json) : "This device has no station radio."};
  },
};
