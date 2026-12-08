import * as M from "./model.js";

const settings = ctx => M.services(ctx.model);
function wlan(ctx) {
  const ap = settings(ctx).wlan;
  if (!ap) throw new Error("Set the SSID with wlan ssid first.");
  return ap;
}

const wlans = ctx => (settings(ctx).wlc ||= {wlans: {}}).wlans;
function wlcWlan(ctx, id) {
  const wlan = wlans(ctx)[id];
  if (!wlan) throw new Error(`Set the SSID with wlan ${id} ssid first.`);
  return wlan;
}

export const WIRELESS_HANDLERS = {
  "wlc.init": ctx => { wlans(ctx); },
  "wlc.ssid": (ctx, [id, ssid]) => {
    const networks = wlans(ctx);
    networks[id] = {...(networks[id] || {security: "open"}), ssid};
  },
  "wlc.security": (ctx, [id, passphrase]) => {
    wlcWlan(ctx, id).security = passphrase === undefined ? "open" : {wpa2psk: passphrase};
  },
  "wlc.vlan": (ctx, [id, vlan]) => { wlcWlan(ctx, id).vlan = vlan; },
  "wlc.no-vlan": (ctx, [id]) => { delete wlcWlan(ctx, id).vlan; },
  "wlc.enabled": (ctx, [id], value) => { wlcWlan(ctx, id).enabled = value === "on"; },
  "wlc.hidden": (ctx, [id], value) => { wlcWlan(ctx, id).hidden = value === "on"; },
  "wlc.remove": (ctx, [id]) => { if (settings(ctx).wlc) delete wlans(ctx)[id]; },
  "controller.set": (ctx, [address]) => { settings(ctx).controller = address; },
  "controller.remove": ctx => { delete settings(ctx).controller; },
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
  const {wlan, wifi, range, pos, wlc, controller} = M.services(model);
  const lines = [];
  if (wlan) {
    lines.push(`wlan ssid ${wirelessWord(wlan.ssid)}`, `wlan channel ${wlan.channel}`,
      wlan.security === "open" ? "wlan security open" : `wlan security wpa2-psk ${wirelessWord(wlan.security.wpa2psk)}`);
    if (wlan.vlan !== undefined) lines.push(`wlan vlan ${wlan.vlan}`);
    if (wlan.hidden !== undefined) lines.push(wlan.hidden ? "wlan hidden" : "no wlan hidden");
  }
  if (wlc) {
    if (!Object.keys(wlc.wlans).length) lines.push("wlc");
    for (const [id, network] of Object.entries(wlc.wlans)) {
      const command = `wlan ${id}`;
      lines.push(`${command} ssid ${wirelessWord(network.ssid)}`,
        network.security === "open" ? `${command} security open` : `${command} security wpa2-psk ${wirelessWord(network.security.wpa2psk)}`);
      if (network.vlan !== undefined) lines.push(`${command} vlan ${network.vlan}`);
      if (network.hidden !== undefined) lines.push(`${network.hidden ? "" : "no "}${command} hidden`);
      if (network.enabled !== undefined) lines.push(`${network.enabled ? "no " : ""}${command} disable`);
    }
  }
  if (controller) lines.push(`controller ${controller}`);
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
  "show.wlc-wlans": ctx => {
    const json = ctx.state().wlc?.wlans || [];
    return {json, text: json.length ? ["ID  SSID  Security  VLAN  State  Clients",
      ...json.map(w => `${w.id}  ${w.ssid}  ${w.security}  ${w.vlan ?? "-"}  ${w.enabled ? "enabled" : "disabled"}  ${w.clients.length}`)].join("\n")
      : "No WLANs configured."};
  },
  "show.wlc-aps": ctx => {
    const json = ctx.state().wlc?.aps || [];
    return {json, text: json.length ? ["AP  Address  State  Clients",
      ...json.map(ap => `${ap.node}  ${ap.address ?? "-"}  ${ap.state}  ${ap.clients}`)].join("\n")
      : "No access points have selected this controller."};
  },
  "show.controller": ctx => {
    const json = ctx.state().controller || null;
    return {json, text: json ? `Controller  ${json.controller ?? "none"}\nState       ${json.state}` : "No controller configured."};
  },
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
