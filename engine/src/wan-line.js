// What a modem's line can carry, worked out from the cable and the modem's settings. A TEACHING MODEL: no radio, no modulation and no noise.
// The cable check (cable.js) and the running network (wan.js) both read this, so a line that cannot work is down with the same reason in both.
import {parseRate} from "./link.js";

/** Metres of telephone line and the ADSL downstream rate still reached (bits/s): the ADSL Forum's published figures for 24 AWG wire,
 *  "General Introduction to Copper Access Technologies" (8.448 Mb/s to 9 000 ft, 6.312 to 12 000 ft, 2.048 to 16 000 ft, 1.544 to
 *  18 000 ft). Upstream is up to 640 kb/s. Past 18 000 ft the service does not run. Real lines vary with their wire and noise. */
export const ADSL_REACH = [[2743, 8.448e6], [3658, 6.312e6], [4877, 2.048e6], [5486, 1.544e6]];
export const ADSL_UP = 640e3;
export const adslDown = metres => ADSL_REACH.find(([m]) => metres <= m)?.[1] ?? 0;

/**
 * Each kind of modem: the service's ceiling (the standard's peak, bits/s) and the plan used when none is set. THE PLAN RATES AND EVERY DELAY
 * ARE CHOSEN FOR TEACHING, not figures from a standard: a provider sells plans far below the ceiling, and delay depends on the whole path.
 *   cable    DOCSIS 3.1: up to 10 Gb/s down and 1 to 2 Gb/s up (CableLabs CM-SP-PHYv3.1, clause 1)
 *   DSL      ADSL: the table above (its rate, not a plan, is the limit)
 *   fiber    GPON: 2.48832 Gb/s down, 1.24416 Gb/s up (ITU-T G.984.1, clause 6)
 *   cellular 4G/5G: peak rates required of 5G are 20 Gb/s down and 10 Gb/s up (ITU-R M.2410, clause 4.1)
 */
export const MODEM_TYPES = {
  "CABLE-MODEM": {name: "cable modem", max: {down: 10e9, up: 2e9}, plan: {down: 100e6, up: 10e6, delay: 10}},
  "DSL-MODEM": {name: "DSL modem", max: {down: ADSL_REACH[0][1], up: ADSL_UP}, plan: {down: ADSL_REACH[0][1], up: ADSL_UP, delay: 20}},
  ONT: {name: "fiber terminal", max: {down: 2488.32e6, up: 1244.16e6}, plan: {down: 500e6, up: 500e6, delay: 2}},
  "CELL-MODEM": {name: "cellular modem", max: {down: 20e9, up: 10e9}, plan: {down: 30e6, up: 10e6, delay: 40}},
};

/** The settings in effect on a modem's line: {down, up (bits/s), delay (ms)}. `opts` are the line cable's options. */
export function modemRates(node, opts = {}) {
  const type = MODEM_TYPES[node.model] || MODEM_TYPES["CABLE-MODEM"], cfg = node.modem || {};
  const rate = key => Math.min(cfg[key] === undefined ? type.plan[key] : parseRate(cfg[key]), type.max[key]);
  let down = rate("down");
  if (node.model === "DSL-MODEM" && opts.length !== undefined) down = Math.min(down, adslDown(opts.length));
  return {down, up: rate("up"), delay: cfg.delay ?? type.plan.delay};
}

/** Why a modem at one end of this cable cannot hold its line (null when it can, or when no end is a modem's Line port). */
export function lineProblem(a, b, opts = {}) {
  for (const e of [a, b]) {
    const [name, port] = e.ref.split(":");
    if (e.node?.kind !== "modem" || port !== "Line0" || e.node.model !== "DSL-MODEM") continue;
    if (opts.length !== undefined && !adslDown(opts.length))
      return `${name}: the telephone line is ${opts.length} m long, and ADSL does not reach past ${ADSL_REACH.at(-1)[0]} m`;
    if (e.node.modem?.telephone && !e.node.modem?.filter)
      return `${name}: a telephone shares this line with no splitter or filter, so the modem cannot stay in step with the provider`;
  }
  return null;
}
