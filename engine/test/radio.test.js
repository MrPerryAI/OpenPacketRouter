// 802.11 standards, signal strength, walls and shared channels.
import test from "node:test";
import assert from "node:assert/strict";
import {loadSpec} from "../src/spec.js";
import {commonStandard, signalDbm, rateFor, wallLoss, overlaps} from "../src/radio.js";

test("the newest standard both ends speak", () => {
  assert.equal(commonStandard("802.11ax", "802.11n", 6), "802.11n");
  assert.equal(commonStandard("802.11ax", "802.11ac", 6), "802.11n");
  assert.equal(commonStandard("802.11g", "802.11ax", 6), "802.11g");
  assert.equal(commonStandard("802.11b", "802.11ax", 36), null);
});

test("signal falls with distance, frequency and walls, and the rate follows it", () => {
  assert.ok(signalDbm(5, 6) > signalDbm(20, 6) && signalDbm(20, 6) > signalDbm(20, 36));
  assert.ok(rateFor("802.11ax", 20, -55) > rateFor("802.11ax", 20, -75));
  assert.equal(rateFor("802.11g", 20, -95), null);
  const walls = [{x: 5, y: -5, w: 10, h: 10, loss: 8}];
  assert.equal(wallLoss(walls, {x: 0, y: 0}, {x: 10, y: 0}), 8);
  assert.equal(wallLoss(walls, {x: 0, y: 0}, {x: 30, y: 0}), 16);
});

test("2.4 GHz channels closer than five apart overlap", () => {
  assert.equal(overlaps(1, 20, 6, 20), false);
  assert.equal(overlaps(1, 20, 5, 20), true);
});

const floor = (wlan, wifi) => loadSpec({version: 1, nodes: [
  {name: "AP", kind: "host", model: "AP", pos: [0, 0], wlan: {ssid: "F", channel: 6, security: "open", ...wlan}},
  {name: "LT", kind: "host", model: "WLAPTOP", pos: [5, 0], wifi: {ssid: "F", ...wifi}, ifaces: {Wlan0: "10.0.0.2/24"}}], links: []});

test("a network that names no standard reports none of this", () => {
  const net = floor({}, {});
  net.run(5);
  const station = net.wireless.stations()[0];
  assert.equal(station.state, "associated");
  assert.equal(station.rate, undefined);
  assert.equal(station.signal, undefined);
  assert.equal(net.wireless.aps()[0].standard, undefined);
});

test("a named standard gives a signal and a speed", () => {
  const net = floor({standard: "802.11n"}, {standard: "802.11ax"});
  net.run(5);
  const station = net.wireless.stations()[0];
  assert.equal(station.standard, "802.11n");
  assert.ok(station.signal < 0 && station.rate > 0);
});
