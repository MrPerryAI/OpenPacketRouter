// How a spec's switch port entry (spec.vlans[port]) reads, for every place Studio shows it. An entry is either the older static form
// ({access: 10} / {trunk: [10, 20], native: 1}) or has a `mode` (access, trunk, dynamic-auto, dynamic-desirable: engine/src/dtp.js).
// A dynamic port's operational state comes from negotiation, which the spec does not hold: it is shown as what it is configured to do.
export function portVlan(c) {
  const e = c || {}, mode = e.mode, dynamic = mode === "dynamic-auto" || mode === "dynamic-desirable";
  const trunk = mode === "trunk" || (!mode && (Array.isArray(e.trunk) || e.trunk === "all"));
  return {trunk, dynamic, mode, access: e.access ?? 1, list: Array.isArray(e.trunk) ? e.trunk : [], allowedAll: e.trunk === undefined || e.trunk === "all", native: e.native};   // allowedAll: `trunk: "all"` (every VLAN) or no list at all
}
/** "access 10", "trunk 10,20 native 1", "dynamic auto (access 10)". */
export function vlanLabel(c) {
  const v = portVlan(c);
  if (v.dynamic) return `${v.mode.replace("-", " ")} (access ${v.access})`;
  return v.trunk ? `trunk ${v.allowedAll ? "all" : v.list.join(",")}${v.native !== undefined ? ` native ${v.native}` : ""}` : `access ${v.access}`;
}
