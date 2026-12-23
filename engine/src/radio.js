// The radio side of 802.11 for projects that name a standard: bands, channel widths, the standard two ends have in common, signal
// strength, the data rate that signal allows, and which channels overlap. A TEACHING MODEL: one antenna stream, no noise, no collisions
// and no protocol overhead, so real throughput is well below the rate shown. A project that names no standard and draws no wall
// behaves as it always did (wireless.js).

/** In order, oldest first. */
export const STANDARDS = ["802.11a", "802.11b", "802.11g", "802.11n", "802.11ac", "802.11ax", "802.11be"];

// Which standards a radio of each kind can speak on each band (GHz). An access point set to a standard also serves the older ones of
// its band. 802.11ac is 5 GHz only; adapters sold as ac also carry 802.11n on 2.4 GHz. 6 GHz (802.11ax, be) is not simulated.
const AP_SPEAKS = {
  "802.11a": {5: ["a"]}, "802.11b": {2.4: ["b"]}, "802.11g": {2.4: ["b", "g"]},
  "802.11n": {2.4: ["b", "g", "n"], 5: ["a", "n"]}, "802.11ac": {5: ["a", "n", "ac"]},
  "802.11ax": {2.4: ["b", "g", "n", "ax"], 5: ["a", "n", "ac", "ax"]},
  "802.11be": {2.4: ["b", "g", "n", "ax", "be"], 5: ["a", "n", "ac", "ax", "be"]},
};
const STATION_SPEAKS = {...AP_SPEAKS, "802.11ac": {2.4: ["b", "g", "n"], 5: ["a", "n", "ac"]}};
/** Channel widths (MHz) each standard allows on each band. 320 MHz (802.11be) exists only at 6 GHz. */
const WIDTHS = {a: {5: [20]}, b: {2.4: [20]}, g: {2.4: [20]}, n: {2.4: [20, 40], 5: [20, 40]}, ac: {5: [20, 40, 80, 160]},
  ax: {2.4: [20, 40], 5: [20, 40, 80, 160]}, be: {2.4: [20, 40], 5: [20, 40, 80, 160]}};
export const ALL_WIDTHS = [20, 40, 80, 160];

export const bandOf = channel => channel <= 14 ? 2.4 : 5;
export const bandsOf = standard => Object.keys(AP_SPEAKS[standard] || {}).map(Number).sort();
export const widthsOf = (standard, channel) => WIDTHS[standard.slice(6)]?.[bandOf(channel)] ?? [];

/**
 * The newest standard an access point and a station share on a channel, or null. Either may be undefined (not stated), which means
 * it speaks whatever the other does.
 */
export function commonStandard(apStandard, stationStandard, channel) {
  const band = bandOf(channel);
  const list = (table, standard) => standard === undefined ? null : table[standard]?.[band] ?? [];
  const a = list(AP_SPEAKS, apStandard), s = list(STATION_SPEAKS, stationStandard);
  const shared = a && s ? a.filter(x => s.includes(x)) : a ?? s ?? [];
  const order = x => STANDARDS.indexOf(`802.11${x}`);
  const best = shared.sort((x, y) => order(x) - order(y)).at(-1);
  return best ? `802.11${best}` : null;
}

// Signal strength: ITU-R P.1238 indoor path loss for an office on one floor, L = 20 log10(f in MHz) + N log10(d in metres) - 28 dB,
// with N = 30 at 2.4 GHz and 31 at 5 GHz (P.1238 table 2). The access point sends 20 dBm (100 mW, the limit for 2.4 GHz in
// ETSI EN 300 328). Antenna gain is not counted. A wall takes off what the project gives it: that figure is chosen for teaching.
export const TX_POWER = 20;
export const DEFAULT_WALL_LOSS = 10;
const PATH = {2.4: {mhz: 2437, n: 30}, 5: {mhz: 5200, n: 31}};
export function signalDbm(distance, channel, wallLoss = 0) {
  const {mhz, n} = PATH[bandOf(channel)];
  return Math.round(TX_POWER - (20 * Math.log10(mhz) + n * Math.log10(Math.max(distance, 1)) - 28) - wallLoss);
}

/** Total loss (dB) of the wall edges the straight line from p to q crosses. A wall is a box {x, y, w, h, loss?} in metres. */
export function wallLoss(walls, p, q) {
  const side = (a, b, c) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
  const crosses = (a, b) => side(p, q, a) !== side(p, q, b) && side(a, b, p) !== side(a, b, q);
  let loss = 0;
  for (const w of walls || []) {
    const c = [{x: w.x, y: w.y}, {x: w.x + w.w, y: w.y}, {x: w.x + w.w, y: w.y + w.h}, {x: w.x, y: w.y + w.h}];
    for (let i = 0; i < 4; i++) if (crosses(c[i], c[(i + 1) % 4])) loss += w.loss ?? DEFAULT_WALL_LOSS;
  }
  return loss;
}

// The weakest signal (dBm, 20 MHz) at which each rate must still be received, and the rate (Mb/s, one spatial stream), from IEEE 802.11:
// DSSS/CCK clauses 15 and 16; OFDM clause 17 (a) and 18 (g), table 17-18; HT clause 19 (table 19-23); VHT clause 21 (table 21-25);
// HE clause 27 (table 27-51); EHT 802.11be clause 36. Each doubling of the channel width needs 3 dB more signal.
const DSSS = [[-80, 1], [-80, 2], [-76, 5.5], [-76, 11]];
const OFDM = [[-82, 6], [-81, 9], [-79, 12], [-77, 18], [-74, 24], [-70, 36], [-66, 48], [-65, 54]];
const MCS_DBM = [-82, -79, -77, -74, -70, -66, -65, -64, -59, -57, -54, -52, -49, -46];
const MCS_RATE = {   // 800 ns guard interval
  n: {20: [6.5, 13, 19.5, 26, 39, 52, 58.5, 65], 40: [13.5, 27, 40.5, 54, 81, 108, 121.5, 135]},
  ac: {20: [6.5, 13, 19.5, 26, 39, 52, 58.5, 65, 78], 40: [13.5, 27, 40.5, 54, 81, 108, 121.5, 135, 162, 180],
    80: [29.3, 58.5, 87.8, 117, 175.5, 234, 263.3, 292.5, 351, 390], 160: [58.5, 117, 175.5, 234, 351, 468, 526.5, 585, 702, 780]},
  ax: {20: [8.6, 17.2, 25.8, 34.4, 51.6, 68.8, 77.4, 86, 103.2, 114.7, 129, 143.4], 40: [17.2, 34.4, 51.6, 68.8, 103.2, 137.6, 154.9, 172.1, 206.5, 229.4, 258.1, 286.8],
    80: [36, 72.1, 108.1, 144.1, 216.2, 288.2, 324.3, 360.3, 432.4, 480.4, 540.4, 600.5], 160: [72.1, 144.1, 216.2, 288.2, 432.4, 576.5, 648.5, 720.6, 864.7, 960.8, 1080.9, 1201]},
};
MCS_RATE.be = {20: [...MCS_RATE.ax[20], 154.9, 172.1], 40: [...MCS_RATE.ax[40], 309.7, 344.1], 80: [...MCS_RATE.ax[80], 648.5, 720.6], 160: [...MCS_RATE.ax[160], 1297.1, 1441.2]};

/** The data rate (Mb/s) a signal allows, or null when it is too weak for any. */
export function rateFor(standard, width, dbm) {
  const kind = standard.slice(6);
  const table = kind === "b" ? DSSS : kind === "a" || kind === "g" ? OFDM
    : (MCS_RATE[kind][width] || MCS_RATE[kind][20]).map((rate, i) => [MCS_DBM[i] + 3 * Math.log2(width / 20), rate]);
  return table.reduce((best, [need, rate]) => dbm >= need ? rate : best, null);
}
/** The weakest signal any standard here can use. */
export const FLOOR_DBM = -82;

/** The slice of spectrum (MHz) a channel of this width occupies. 2.4 GHz channels are 5 MHz apart and 22 MHz wide, so only 1, 6 and 11 are clear of each other. */
export function spectrum(channel, width = 20) {
  if (bandOf(channel) === 2.4) {
    const centre = 2407 + 5 * channel;
    if (width < 40) return [centre - 11, centre + 11];
    const mid = channel <= 7 ? centre + 10 : centre - 10;
    return [mid - 22, mid + 22];
  }
  // 5 GHz channels are bonded in fixed blocks from channel 36
  const step = width / 5, first = 36 + Math.floor((channel - 36) / step) * step;
  const low = 5000 + 5 * first - 10;
  return [low, low + width];
}
export const overlaps = (a, wa, b, wb) => { const [x, y] = spectrum(a, wa), [p, q] = spectrum(b, wb); return x < q && p < y; };
