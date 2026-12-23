// What a switch's `dot1x` may hold (dot1x.js has the behaviour). Messages are for students.
import {defaultSwitchportMode} from "./models.js";

const object = v => v !== null && typeof v === "object" && !Array.isArray(v);
const whole = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const vlan = v => whole(v, 1, 4094);
const PORT = {
  control: v => ["auto", "force-authorized", "force-unauthorized"].includes(v), pae: v => v === "authenticator", mab: v => v === true,
  hostMode: v => ["single-host", "multi-host", "multi-domain"].includes(v), violation: v => ["shutdown", "restrict", "protect"].includes(v),
  reauth: v => v === true, reauthPeriod: v => whole(v, 1, 65535), txPeriod: v => whole(v, 1, 65535), quiet: v => whole(v, 0, 65535),
  guestVlan: vlan, authFailVlan: vlan, criticalVlan: vlan, serverAlive: v => v === true,
};

/** fail(key suffix, message) for each problem with node n's `dot1x`. */
export function dot1xProblems(n, hasPort, fail) {
  const d = n.dot1x;
  if (!object(d) || Object.keys(d).some(k => k !== "system" && k !== "ports") || (d.system !== undefined && typeof d.system !== "boolean") || (d.ports !== undefined && !object(d.ports)))
    return fail("", "802.1X settings are a global on/off switch and a list of ports");
  for (const [port, c] of Object.entries(d.ports || {})) {
    const key = `.ports.${port}`;
    if (!object(c) || !Object.entries(c).every(([k, v]) => Object.hasOwn(PORT, k) && PORT[k](v))) { fail(key, `${port}: a setting of 802.1X is not valid`); continue; }
    if (Object.values(n.channels || {}).some(ch => ch.ports?.includes(port)) || n.channels?.[port]) { fail(key, `${port}: 802.1X cannot run on a port-channel or one of its member ports`); continue; }
    if (!hasPort(port)) { fail(key, `${port}: no cable or port of that name`); continue; }
    if ([n.ifaces, n.ifaces6, n.linkLocal6].some(o => o && Object.hasOwn(o, port))) { fail(key, `${port}: 802.1X works on a switched port, and this one is an IP interface`); continue; }
    const v = n.vlans?.[port], mode = v?.mode ?? (v?.trunk ? "trunk" : v?.access !== undefined ? "access" : defaultSwitchportMode(n) ?? "access");
    if (mode === "trunk") fail(key, `${port}: 802.1X works on an access port, and this one is a trunk`);
    else if (mode !== "access") fail(key, `${port}: 802.1X works on an access port: type "switchport mode access" first`);
    if (n.monitor && Object.values(n.monitor).some(m => m.destination === port)) fail(key, `${port}: 802.1X cannot run on a mirroring destination port`);
  }
}
