export const MAP_UNITS_PER_METRE = 4;

export const radioLayout = layout => Object.fromEntries(Object.entries(layout).map(([name, {x, y}]) =>
  [name, {x: x / MAP_UNITS_PER_METRE, y: y / MAP_UNITS_PER_METRE}]));

const STATE = {
  "not configured": "No network selected",
  scanning: "Scanning",
  authenticating: "Authenticating",
  associating: "Associating",
  handshake: "Checking passphrase",
  associated: "Connected",
  "failed (wrong key)": "Wrong passphrase",
  "not in range": "Out of range",
  "radio off": "Radio off",
  "association refused": "Association refused",
  disassociated: "Disconnected",
};
export const stationLabel = state => STATE[state] || "Disconnected";
export const securityLabel = security => security === "open" ? "Open" : security;
