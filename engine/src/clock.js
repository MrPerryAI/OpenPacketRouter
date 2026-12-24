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
  constructor(net, {scale = 1, tickMs = 100, now = () => Date.now(), setTimer = (f, ms) => setTimeout(f, ms), clearTimer = t => clearTimeout(t), maxWallStep = 2, onTick = null, budgetMs = 60, resumeLag = false, maxEvents = 200000, onError = null} = {}) {
    this.onError = onError;   // an exception from the network stops the clock and comes here (without it, it is thrown)
    this.net = net; this.scale = scale; this.tickMs = tickMs; this.now = now; this.setTimer = setTimer; this.clearTimer = clearTimer;
    this.maxWallStep = maxWallStep;   // seconds of wall time one tick may account for (a throttled background tab must not leap far ahead)
    this.onTick = onTick; this.budgetMs = budgetMs; this.resumeLag = resumeLag; this.maxEvents = maxEvents; this.lagging = false; this.running = false; this._timer = null; this._last = 0;
  }
  /** Point the clock at another network (the project was rebuilt). */
  setNet(net) { this.net = net; this._last = this.now(); }
  setScale(scale) { this.tick(); this._last = this.now();   // time still owed is dropped, not run at the new speed
    this.scale = Math.max(0, +scale || 0); }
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
  _arm() { this._timer = this.setTimer(() => { this._timer = null; if (!this.running) return; this.tick(); if (this.running) this._arm(); }, this.resumeLag && this.lagging && this.scale > 0 ? 0 : this.tickMs); }
  /** Account for the wall time since the last tick: run the network that many (scaled) simulated seconds. Heavy traffic (a storm) is cut
   *  off after `budgetMs` of real time: the simulation then runs slower than real time (`lagging`) instead of freezing the page. Returns the seconds advanced. */
  tick() {
    if (!this.running) return 0;
    try { return this._tick(); }
    catch (e) {
      this.running = false;
      if (this._timer !== null) { this.clearTimer(this._timer); this._timer = null; }
      if (!this.onError) throw e;
      this.onError(e);
      return 0;
    }
  }
  _tick() {
    const t = this.now(), wall = Math.min(this.maxWallStep, Math.max(0, (t - this._last) / 1000)); this._last = t;
    const net = this.net, from = net.time, target = from + wall * this.scale;
    if (target > from) {
      net._start(); this.lagging = false;
      for (let n = 0; ; n++) {
        const next = net.nextEventTime();
        if (next === null || next > target) break;
        net.stepEvent();
        if (n >= this.maxEvents || this.now() - t > this.budgetMs) { this.lagging = true; break; }
      }
      if (!this.lagging && net.time < target) net.time = target;
      // A sliced clock yields to input between batches. Keep only the unspent part
      // of this tick, still bounded by maxWallStep on the next turn.
      if (this.resumeLag && this.lagging) this._last -= (target - net.time) * 1000 / this.scale;
    }
    const dt = net.time - from;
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
