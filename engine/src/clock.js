// A clock that lets a live Network run in (scaled) real time, or be moved by hand.
//
//   const clock = new Clock(net, {scale: 1});
//   clock.start();            // net.time follows the wall clock x scale; timers fire, tables age, protocols converge
//   clock.pause();            // frozen: nothing happens until start() / advance() / stepEvent()
//   clock.advance(30);        // move 30 simulated seconds at once (the deterministic path tests and validators use)
//   clock.stepEvent();        // process exactly one pending event (Simulation mode's "forward")
//
// The engine itself never reads the wall clock: `Network.run` only moves virtual time. This driver is the only place real time
// enters, and it is optional, so every validated `run` path stays byte-identical. Tests pass their own `now` / `setTimer`.

export class Clock {
  constructor(net, {scale = 1, tickMs = 100, now = () => Date.now(), setTimer = (f, ms) => setTimeout(f, ms), clearTimer = t => clearTimeout(t), maxWallStep = 2, onTick = null} = {}) {
    this.net = net; this.scale = scale; this.tickMs = tickMs; this.now = now; this.setTimer = setTimer; this.clearTimer = clearTimer;
    this.maxWallStep = maxWallStep;   // seconds of wall time one tick may account for (a throttled background tab must not leap far ahead)
    this.onTick = onTick; this.running = false; this._timer = null; this._last = 0;
  }
  /** Point the clock at another network (the project was rebuilt). */
  setNet(net) { this.net = net; this._last = this.now(); }
  setScale(scale) { this.tick(); this.scale = Math.max(0, +scale || 0); }
  start() {
    if (this.running) return;
    this.running = true; this._last = this.now();
    this._arm();
  }
  pause() {
    if (!this.running) return;
    this.tick();
    this.running = false;
    if (this._timer !== null) { this.clearTimer(this._timer); this._timer = null; }
  }
  _arm() { this._timer = this.setTimer(() => { this._timer = null; if (!this.running) return; this.tick(); if (this.running) this._arm(); }, this.tickMs); }
  /** Account for the wall time since the last tick: run the network that many (scaled) simulated seconds. Returns the seconds advanced. */
  tick() {
    if (!this.running) return 0;
    const t = this.now(), wall = Math.min(this.maxWallStep, Math.max(0, (t - this._last) / 1000)); this._last = t;
    const dt = wall * this.scale;
    if (dt > 0) this.net.run(this.net.time + dt);
    if (this.onTick) this.onTick(dt);
    return dt;
  }
  /** Move `seconds` of simulated time at once, running or not. */
  advance(seconds) {
    this.net.run(this.net.time + seconds);
    if (this.onTick) this.onTick(seconds);
    return this.net.time;
  }
  /** Process one pending event (frames in flight and protocol timers count). Returns the event time, or null when nothing is pending. */
  stepEvent() {
    const t = this.net.stepEvent();
    if (this.onTick) this.onTick(0);
    return t;
  }
}
