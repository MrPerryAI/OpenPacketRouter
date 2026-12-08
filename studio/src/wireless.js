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
  "radio off": "Radio off",
  "association refused": "Association refused",
  disassociated: "Disconnected",
};
export const stationLabel = state => STATE[state] || "Disconnected";
export const securityLabel = security => security === "open" ? "Open" : security === "WPA2-PSK" ? "WPA2 personal" : security;

const AP_JOIN = {"not configured": "No controller configured", discovering: "Looking for controller", joined: "Joined", lost: "Controller unreachable"};
export const apJoinState = state => AP_JOIN[state] ?? "No controller configured";
