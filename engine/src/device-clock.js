const DEFAULT_TIME = "2000-01-01T00:00:00Z";
export const NTP_EPOCH = 2208988800;

export function setDeviceClock(node, stamp) {
  node.clockOffset = Date.parse(stamp ?? DEFAULT_TIME) - node.net.time * 1000;
}

export const deviceOffset = node => node.clockOffset ?? Date.parse(DEFAULT_TIME);

export function deviceTime(node, time = node.net.time) {
  return deviceOffset(node) + time * 1000;
}

export function ntpTime(node) {
  return deviceTime(node) / 1000 + NTP_EPOCH;
}
