// The access point form: standard, channel and width chosen together are applied together.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../../cli/src/index.js";
import {engineBackend} from "../../cli/src/backends/engine.js";
import {wirelessWord} from "../../cli/src/wireless.js";
import {apCommands} from "../../studio/src/wireless.js";
import {STANDARDS, bandsOf, bandOf, widthsOf} from "../../engine/src/radio.js";

const CHANNELS = [1, 6, 11, 36, 40];
const form = (standard, channel, width = 20) => ({ssid: "F", channel: String(channel), standard, width: String(width), secure: false, psk: "", vlan: ""});

test("every valid choice applies from every valid starting point", () => {
  const every = STANDARDS.flatMap(s => CHANNELS.filter(c => bandsOf(s).includes(bandOf(c))).flatMap(c => widthsOf(s, c).map(w => [s, c, w])));
  const starts = [["802.11g", 6, 20], ["802.11ac", 36, 80], ["", 11, 20], ["802.11b", 1, 20]];
  for (const [s0, c0, w0] of starts) for (const [s, c, w] of every) {
    const b = engineBackend({version: 1, nodes: [{name: "AP", kind: "host", model: "AP", wlan: {ssid: "F", channel: c0, security: "open", ...(s0 ? {standard: s0} : {}), ...(w0 > 20 ? {width: w0} : {})}}], links: []});
    const console = createSession(b, "AP", {mode: "config"}), made = apCommands(form(s, c, w), wirelessWord);
    for (const line of made.commands) assert.equal(console.exec(line).output, "", `${s0 || "none"}/${c0} to ${s}/${c}/${w}: ${line}`);
    const now = b.spec().nodes[0].wlan;
    assert.deepEqual([now.standard, now.channel, now.width ?? 20], [s, c, w]);
  }
});

test("a choice that cannot work names what is wrong and sends nothing", () => {
  const made = apCommands(form("802.11g", 36), wirelessWord);
  assert.equal(made.commands, undefined);
  assert.match(made.error, /802\.11g works at 2\.4 GHz.*channel/);
});
