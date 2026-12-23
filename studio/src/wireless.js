import {bandsOf, bandOf, widthsOf} from "../../engine/src/radio.js";
export const MAP_UNITS_PER_METRE = 4;

export const radioLayout = layout => Object.fromEntries(Object.entries(layout).map(([name, {x, y}]) =>
  [name, {x: x / MAP_UNITS_PER_METRE, y: y / MAP_UNITS_PER_METRE}]));

const STATE = {
  "not configured": "No network selected",
  scanning: "Scanning",
  authenticating: "Authenticating",
  associating: "Associating",
  handshake: "Installing session keys",
  "checking credentials": "Checking credentials",
  "credentials rejected": "Username or password rejected",
  "radius unavailable": "RADIUS server unavailable",
  associated: "Connected",
  "failed (wrong key)": "Wrong passphrase",
  "not in range": "Out of range",
  "no common standard": "No standard in common",
  "radio off": "Radio off",
  "association refused": "Association refused",
  disassociated: "Disconnected",
};
export const stationLabel = state => STATE[state] || "Disconnected";
export const securityLabel = security => security === "open" ? "Open" : security === "WPA2-PSK" ? "WPA2 personal" : security;

const AP_JOIN = {"not configured": "No controller configured", discovering: "Looking for controller", joined: "Joined", lost: "Controller unreachable"};
export const apJoinState = state => AP_JOIN[state] ?? "No controller configured";

/**
 * The commands the access point form sends. The standard comes off first and goes on after the channel: whatever the two were and are
 * to be, no step is refused because of the old value of the other. A choice that cannot work is reported before anything is sent.
 */
export function apCommands({ssid, channel, standard, width, secure, psk, vlan}, word) {
  if (standard && !bandsOf(standard).includes(bandOf(Number(channel))))
    return {error: `${standard} works at ${bandsOf(standard).join(" and ")} GHz: choose a channel in that band, or another standard. Nothing was changed.`};
  const wide = standard && Number(width) > 20 && widthsOf(standard, Number(channel)).includes(Number(width));
  return {commands: [`wlan ssid ${word(ssid)}`, "no wlan standard", `wlan channel ${channel}`,
    ...(standard ? [`wlan standard ${standard}`, wide ? `wlan width ${width}` : "no wlan width"] : []),
    secure ? `wlan security wpa2-psk ${word(psk)}` : "wlan security open",
    vlan.trim() ? `wlan vlan ${vlan.trim()}` : "no wlan vlan"]};
}
