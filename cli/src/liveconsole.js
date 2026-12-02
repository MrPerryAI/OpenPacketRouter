// The interactive terminal on a live network: simulated time follows real time (scaled), and the device's event and debug messages
// appear on the screen as they happen, like a router's console.
//
//   const live = startLive({backend, session, rl, out: process.stdout, speed: 1});
//   live.executing(true / false)   around a command: messages printed while a command runs go before its output
//   live.stop()
//
// `logging synchronous` (under `line con 0`): after a message the prompt and whatever has been typed so far are drawn again. Without it the
// message simply interrupts: the typed text stays in the line buffer but the prompt is not redrawn, as on a real console.

import {clock as clockMod} from "./engine-modules.js";
const {Clock} = clockMod;

/** What to write for one message while the user sits at the prompt: pure, so a test can check the exact bytes. */
export function renderMessage(text, {synchronous, typing}) {
  if (synchronous) return {before: "\r\x1b[2K", text: text + "\n", redraw: true};   // erase the prompt line, print, then redraw prompt and input
  return {before: typing ? "\n" : "", text: text + "\n", redraw: false};
}

export function startLive({backend, session, rl, out = process.stdout, speed = 1, tickMs = 100, setTimer = setInterval, clearTimer = clearInterval, now = Date.now}) {
  backend.setRealtime?.(true);
  const net = backend.network();
  if (!net) return {executing() {}, stop() {}, clock: null};
  const clock = new Clock(net, {scale: speed, now, setTimer: () => 0, clearTimer: () => {}});
  clock.running = true; clock._last = now();   // ticks come from the loop below, which also lets the backend apply configuration changes first
  let busy = false;
  const off = session.onMessage(({text, synchronous}) => {
    const typing = !!rl?.line;
    if (busy || !rl) { out.write(text + "\n"); return; }
    const r = renderMessage(text, {synchronous, typing});
    out.write(r.before + r.text);
    if (r.redraw) rl.prompt(true);
  });
  const timer = setTimer(() => {
    const n = backend.network();   // a configuration change typed since the last tick is applied here
    if (!n) return;
    if (n !== clock.net) clock.setNet(n);
    clock.tick();
  }, tickMs);
  return {executing: v => { busy = v; if (!v) clock._last = now(); }, stop() { clearTimer(timer); off(); }, clock};
}
