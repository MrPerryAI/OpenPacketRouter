// The VLAN database of one switch (teaching model of what a Catalyst keeps in vlan.dat; there is no VTP here, so every switch's database is its own).
//
// Rules this module encodes (and Switch in network.js enforces):
//   - VLAN 1 and 1002-1005 always exist and cannot be deleted. 1-1005 is the normal range; 1006-4094 is the extended range, allowed because
//     no VTP runs (a switch in VTP transparent/off mode accepts them).
//   - A VLAN that is not in the database, or whose state is not "active", forwards nothing: an access port assigned to it is "inactive"
//     (the port keeps its configuration and carries traffic again the moment the VLAN is created or reactivated), a trunk does not carry
//     it even if its allowed list names it, and an SVI for it is down.
//   - "state": "suspend" (CLI: `state suspend`) and "shutdown": true (CLI: `shutdown` inside `vlan N`) both stop forwarding; `show vlan`
//     tells them apart (suspended / act/lshut).
//
// Spec: node key `vlanDb`: {"10": {"name": "sales"}, "20": {"state": "suspend"}, ...}. When the key is present it is authoritative. A switch
// without it has an implicit database: every VLAN its ports, SVIs or `vlanNames` / `vlanIds` mention exists and is active (how older specs and the
// Linux-validated scenarios behave). teaching model: follows documented behaviour, not compared frame-for-frame with real equipment.

export const BUILTIN_VLANS = {1: "default", 1002: "fddi-default", 1003: "token-ring-default", 1004: "fddinet-default", 1005: "trnet-default"};
export const isBuiltinVlan = id => id in BUILTIN_VLANS;
export const VLAN_STATES = ["active", "suspend"];

export class VlanDb {
  /** cfg: the spec's `vlanDb` object. */
  constructor(cfg = {}) {
    this.map = new Map();
    for (const [id, name] of Object.entries(BUILTIN_VLANS)) this.map.set(+id, {name, state: "active", shutdown: false});
    for (const [id, e] of Object.entries(cfg)) {
      const cur = this.map.get(+id) || {name: `VLAN${String(id).padStart(4, "0")}`, state: "active", shutdown: false};
      this.map.set(+id, {name: e?.name ?? cur.name, state: e?.state ?? cur.state, shutdown: !!e?.shutdown});
    }
  }
  exists(id) { return this.map.has(id); }
  /** "active" | "suspend" | "act/lshut" | null (not in the database). */
  status(id) { const e = this.map.get(id); return !e ? null : e.state === "suspend" ? "suspend" : e.shutdown ? "act/lshut" : "active"; }
  active(id) { return this.status(id) === "active"; }
  name(id) { return this.map.get(id)?.name ?? null; }
  /** [{id, name, status}] sorted by id. */
  list() { return [...this.map].sort((a, b) => a[0] - b[0]).map(([id, e]) => ({id, name: e.name, status: this.status(id)})); }
}
