import {radiusGrantLines} from "./dot1x.js";
import * as M from "./model.js";
import {radio} from "./engine-modules.js";
const {widthsOf, bandsOf, bandOf} = radio;
/** A standard works in some bands only. Refused here, with the way out: each of the two commands would otherwise block the other. */
const fits = (standard, channel) => {
  if (standard && !bandsOf(standard).includes(bandOf(channel)))
    throw new Error(`${standard} works at ${bandsOf(standard).join(" and ")} GHz: channel ${channel} is in the ${bandOf(channel)} GHz band. To change band, type "no wlan standard" first, then the channel, then the standard.`);
};

const settings = ctx => M.services(ctx.model);
function wlan(ctx) {
  const ap = settings(ctx).wlan;
  if (!ap) throw new Error("Set the SSID with wlan ssid first.");
  return ap;
}

/** The adapter's standard belongs to the hardware: joining or leaving a network keeps it. */
const adapter = ctx => settings(ctx).wifi?.standard ? {standard: settings(ctx).wifi.standard} : {};
const controller = ctx => settings(ctx).wlc ||= {wlans: {}};
const wlans = ctx => controller(ctx).wlans;
const radius = ctx => settings(ctx).radius ||= {clients: {}, users: {}};
function setRadiusEntry(ctx, field, key, value) {
  const config = value === undefined ? settings(ctx).radius : radius(ctx);
  if (!config) return;
  if (value === undefined) { delete config[field][key]; if (field === "users") for (const extra of ["vlan", "voice"]) { delete config[extra]?.[key]; if (config[extra] && !Object.keys(config[extra]).length) delete config[extra]; } }
  else config[field] = {...config[field], [key]: value};
}
function wlcWlan(ctx, id) {
  const wlan = wlans(ctx)[id];
  if (!wlan) throw new Error(`Set the SSID with wlan ${id} ssid first.`);
  return wlan;
}

/** A small device with one connection that is plugged in and has no wireless settings. */
const onCable = ctx => settings(ctx).wifi === undefined && String(settings(ctx).hardware?.model).startsWith("IOT-") && ctx.cabled();
/** Choose (or clear) the wireless network. On a small device the radio takes the place of the network port. */
function joinWifi(ctx, wifi) {
  const unplugs = onCable(ctx);
  settings(ctx).wifi = {...adapter(ctx), ...wifi};
  if (unplugs) return {out: "The cable is taken out: this device now uses its radio."};
}

export const WIRELESS_HANDLERS = {
  "wlc.init": ctx => { controller(ctx); },
  "wlc.reset": ctx => { delete settings(ctx).wlc; },
  "wlc.radius": (ctx, [address, secret]) => { controller(ctx).radius = {address, secret}; },
  "wlc.no-radius": ctx => { if (settings(ctx).wlc) delete settings(ctx).wlc.radius; },
  "wlc.enterprise": (ctx, [id]) => { wlcWlan(ctx, id).security = "enterprise"; },
  "radius.init": ctx => { radius(ctx); },
  "radius.reset": ctx => { delete settings(ctx).radius; },
  "radius.client": (ctx, [address, secret]) => setRadiusEntry(ctx, "clients", address, secret),
  "radius.user": (ctx, [username, password]) => setRadiusEntry(ctx, "users", username, password),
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
  "wlan.channel": (ctx, [channel]) => { fits(wlan(ctx).standard, channel); wlan(ctx).channel = channel; },
  "wlan.security": (ctx, [passphrase]) => { wlan(ctx).security = passphrase === undefined ? "open" : {wpa2psk: passphrase}; },
  "wlan.vlan": (ctx, [vlan]) => { wlan(ctx).vlan = vlan; },
  "wlan.no-vlan": ctx => { delete wlan(ctx).vlan; },
  "wlan.hidden": (ctx, args, mode) => { wlan(ctx).hidden = mode === "on"; },
  "wireless.range": (ctx, [range]) => { settings(ctx).range = range; },
  "wireless.no-range": ctx => { delete settings(ctx).range; },
  "wireless.no-position": ctx => { delete settings(ctx).pos; },
  "wireless.position": (ctx, pos) => { settings(ctx).pos = pos; },
  "wifi.ssid": (ctx, [ssid, psk]) => joinWifi(ctx, {ssid, ...(psk === undefined ? {} : {psk})}),
  "wifi.enterprise": (ctx, [ssid, username, password]) => joinWifi(ctx, {ssid, enterprise: {username, password}}),
  "wifi.disconnect": ctx => {   // a small device on its cable has no network to leave
    if (settings(ctx).wifi === undefined && String(settings(ctx).hardware?.model).startsWith("IOT-")) return;
    return joinWifi(ctx, {});
  },
  "wifi.wired": ctx => { delete settings(ctx).wifi; },
  "wifi.standard": (ctx, args, standard) => {
    if (onCable(ctx)) throw new Error("This device uses its cable. Join a wireless network first with wifi ssid.");
    return joinWifi(ctx, {...settings(ctx).wifi, standard});
  },
  "wifi.no-standard": ctx => { delete settings(ctx).wifi?.standard; },
  "wlan.standard": (ctx, args, standard) => { fits(standard, wlan(ctx).channel); wlan(ctx).standard = standard; if (!widthsOf(standard, wlan(ctx).channel).includes(wlan(ctx).width)) delete wlan(ctx).width; },
  "wlan.no-standard": ctx => { delete wlan(ctx).standard; delete wlan(ctx).width; },
  "wlan.width": (ctx, [width]) => { wlan(ctx).width = +width; },
  "wlan.no-width": ctx => { delete wlan(ctx).width; },
};

export const wirelessWord = value => /^[!-~]+$/.test(value) && !/["\\|?]/.test(value) ? value : JSON.stringify(value);

export function wirelessLines(model) {
  const {wlan, wifi, range, pos, wlc, controller, radius} = M.services(model);
  const lines = [];
  if (wlan) {
    lines.push(`wlan ssid ${wirelessWord(wlan.ssid)}`, `wlan channel ${wlan.channel}`,
      wlan.security === "open" ? "wlan security open" : `wlan security wpa2-psk ${wirelessWord(wlan.security.wpa2psk)}`);
    if (wlan.vlan !== undefined) lines.push(`wlan vlan ${wlan.vlan}`);
    if (wlan.hidden !== undefined) lines.push(wlan.hidden ? "wlan hidden" : "no wlan hidden");
    if (wlan.standard) lines.push(`wlan standard ${wlan.standard}`);
    if (wlan.width !== undefined) lines.push(`wlan width ${wlan.width}`);
  }
  if (wlc) {
    if (wlc.radius) lines.push(`wlc radius ${wlc.radius.address} secret ${wirelessWord(wlc.radius.secret)}`);
    else if (!Object.keys(wlc.wlans).length) lines.push("wlc");
    for (const [id, network] of Object.entries(wlc.wlans)) {
      const command = `wlan ${id}`;
      lines.push(`${command} ssid ${wirelessWord(network.ssid)}`,
        network.security === "open" ? `${command} security open` : network.security === "enterprise" ?
          `${command} security wpa2-enterprise` : `${command} security wpa2-psk ${wirelessWord(network.security.wpa2psk)}`);
      if (network.vlan !== undefined) lines.push(`${command} vlan ${network.vlan}`);
      if (network.hidden !== undefined) lines.push(`${network.hidden ? "" : "no "}${command} hidden`);
      if (network.enabled !== undefined) lines.push(`${network.enabled ? "no " : ""}${command} disable`);
    }
  }
  if (controller) lines.push(`controller ${controller}`);
  if (wifi?.enterprise) lines.push(`wifi ssid ${wirelessWord(wifi.ssid)} username ${wirelessWord(wifi.enterprise.username)} password ${wirelessWord(wifi.enterprise.password)}`);
  else if (wifi && wifi.ssid !== undefined) lines.push(`wifi ssid ${wirelessWord(wifi.ssid)}${wifi.psk === undefined ? "" : " psk " + wirelessWord(wifi.psk)}`);
  else if (wifi && !wifi.standard) lines.push("wifi disconnect");
  if (wifi?.standard) lines.push(`wifi standard ${wifi.standard}`);
  if (radius) {
    lines.push("radius server");
    for (const [ip, secret] of Object.entries(radius.clients)) lines.push(`radius client ${ip} secret ${wirelessWord(secret)}`);
    for (const [user, password] of Object.entries(radius.users)) lines.push(`radius user ${wirelessWord(user)} password ${wirelessWord(password)}`);
    lines.push(...radiusGrantLines(radius));
  }
  if (range !== undefined) lines.push(`${wifi || ["WPC", "WLAPTOP"].includes(M.services(model).hardware?.model) ? "wifi" : "wlan"} range ${range}`);
  if (pos) lines.push(`wireless position ${pos.join(" ")}`);
  return lines.length ? [...lines, "!"] : [];
}

const property = (name, value) => value == null ? null : `${name.padEnd(12)} ${value}`;
const describe = ({ssid, state, channel, bssid, security, range, vlan, hidden, standard, band, width, signal, rate, sharesAirWith}) => [
  property("State", state), property("SSID", ssid), property("Channel", channel), property("BSSID", bssid),
  property("Security", security), property("Range", range == null ? null : `${range} m`),
  property("VLAN", vlan), property("Hidden", hidden == null ? null : hidden ? "yes" : "no"),
  property("Standard", standard === undefined ? null : standard ?? "none in common"), property("Band", band),
  property("Width", width == null ? null : `${width} MHz`), property("Signal", signal == null ? null : `${signal} dBm`),
  property("Rate", rate === undefined ? null : rate === null ? "too weak to connect" : `${rate} Mb/s`),
  property("Shares air", sharesAirWith?.join(", ")),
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
    return {json, text: json.length ? json.map(client => `${client.node}  ${client.mac}  ${client.state}${client.signal === undefined ? "" : `  ${client.signal} dBm`}${client.rate ? `  ${client.standard} ${client.rate} Mb/s` : ""}`).join("\n") : "No associated stations."};
  },
  "show.wifi": ctx => {
    const json = ctx.state().wifi || null;
    return {json, text: json ? describe(json) : "This device has no station radio."};
  },
};
