// IGMP in Studio: its colour and list line, the inspector's card, and a filter entry.
import test from "node:test";
import assert from "node:assert/strict";
import {frameKind, describeFrame} from "../../studio/src/sim.js";
import {decodeStep} from "../../studio/src/pdu.js";
import {KINDS, kindName} from "../../studio/src/constants.js";

const igmp = (type, group, dst = group, extra = {}) => ({type: "ipv4", src: "02:00:00:00:00:01", dst: "01:00:5e:01:01:01",
  ip: {src: "10.0.0.2", dst, ttl: 1, proto: "igmp", igmp: {type, group, ...extra}}});

test("an IGMP message has its own kind and says who wants what", () => {
  assert.equal(frameKind(igmp("report", "239.1.1.1")), "igmp");
  assert.ok(KINDS.includes("igmp")); assert.equal(kindName("igmp"), "IGMP");
  assert.equal(describeFrame(igmp("report", "239.1.1.1")), "IGMP report: member of 239.1.1.1: 10.0.0.2 → 239.1.1.1");
  assert.match(describeFrame(igmp("leave", "239.1.1.1", "224.0.0.2")), /^IGMP leave: 239\.1\.1\.1/);
  assert.match(describeFrame(igmp("query", "0.0.0.0", "224.0.0.1")), /^IGMP query: who is in any group\?/);
});

test("the inspector shows the message inside the IP packet", () => {
  const cards = decodeStep({frame: igmp("query", "0.0.0.0", "224.0.0.1", {maxResp: 100}), from: "Q", fromIf: "p1", to: "H", toIf: "eth0", link: 0, t: 0, arrive: 0.001}, {links: [["Q:p1", "H:eth0"]]});
  const card = cards.find(c => c.title === "Layer 3 · IGMPv2 query, carried directly in IP");
  assert.ok(card, cards.map(c => c.title).join());
  assert.deepEqual(Object.fromEntries(card.rows), {"Carried in": "IP protocol 2 (no TCP or UDP)", "Group": "every group", "Answer within": "10 s"});
});

test("a switch with IGMP snooping is listed among the behaviour compared with Linux", async () => {
  const {validatedAgainst} = await import("../../studio/src/validated.js");
  const names = extra => validatedAgainst({nodes: [{name: "S", kind: "switch", ...extra}]}).map(x => x.feature);
  assert.ok(names({igmp: {querier: true}}).includes("IGMP snooping"));
  assert.ok(!names({}).includes("IGMP snooping"));
});

test("the Actions list says who joins, leaves and sends", async () => {
  const {actionLabel} = await import("../../studio/src/sim.js");
  const G = "239.1.1.1";
  assert.equal(actionLabel({do: "igmpJoin", src: "B", group: G}), "B joins 239.1.1.1");
  assert.equal(actionLabel({do: "igmpLeave", src: "B", group: G}), "B leaves 239.1.1.1");
  assert.equal(actionLabel({do: "multicast", src: "A", group: G, port: 9000, count: 3}), "A sends 3 to 239.1.1.1");
  assert.equal(actionLabel({do: "multicast", src: "A", group: G, port: 9000}), "A sends 1 to 239.1.1.1");
  assert.equal(actionLabel({do: "igmpSnooping", switch: "S"}), "IGMP snooping table of S");
  assert.equal(actionLabel({do: "ping", src: "A", dst: "10.0.0.2"}), "ping A → 10.0.0.2");
});

test("a switch asking the querier to ask is not called a leave from group 0.0.0.0", () => {
  const f = igmp("leave", "0.0.0.0", "224.0.0.2");
  assert.equal(describeFrame(f), "IGMP request: a switch asks the querier to ask who is listening: 10.0.0.2 → 224.0.0.2");
});
