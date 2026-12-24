import assert from "node:assert/strict";
import test from "node:test";
import { renderGuide } from "../../studio/src/guide.js";

test("developer sections and their subheadings stay out of the student guide", () => {
  const html = renderGuide([
    "# Lab",
    "## Run it from a terminal",
    "Shell instructions.",
    "### Setup",
    "More shell instructions.",
    "## Exercise",
    "### For developers",
    "Maintenance notes.",
    "### Inspect the device",
    "On **A**, use `show interfaces`.",
    "### Export command",
    "On **B**, use `show interfaces | json`.",
    "### Terminal command",
    "```bash",
    "# This comment is inside a code fence",
    "node cli/bin/opr-cli.mjs example",
    "```",
    "### Network file",
    "Read `spec.json`.",
    "### Run command",
    "Use `openpacketrouter.mjs run`.",
    "## Check your work",
    "Use `show ip route`.",
  ].join("\n"), ["A", "B"], "B");

  assert.doesNotMatch(html, /Run it|Setup|For developers|Maintenance notes|Export command|Terminal command|inside a code fence|Network file|Run command|opr-cli|openpacketrouter|spec\.json|\| json/);
  assert.match(html, /<h3>Exercise<\/h3>/);
  assert.match(html, /<h4>Inspect the device<\/h4>/);
  assert.match(html, /<h3>Check your work<\/h3>/);
  assert.match(html, /data-device="A" data-cmd="show ip route"/);
});

test("fault-finding guides leave the diagnosis to the student", async () => {
  const {readFile} = await import("node:fs/promises");
  const guide = id => readFile(new URL("../../docs/labs/" + id + ".md", import.meta.url), "utf8");
  assert.doesNotMatch(await guide("ensa-16-ipsec-faults"), /Office-Link-|group 14|deny ip|set the key|access list fault/i);
  assert.doesNotMatch(await guide("net-03-fix-vlan-and-dns-faults"), /SW2 Fa0\/2|on SW1.*allow|fault is in the switches|wrong DNS server/i);
});

test("the merged VPN hint shows both settings to compare", async () => {
  const {readFile} = await import("node:fs/promises");
  const {mergeRows, runPracticeChecks} = await import("../../cli/src/checks.js");
  const spec = JSON.parse(await readFile(new URL("../../examples/ensa-16-ipsec-faults/spec.json", import.meta.url)));
  const vpn = mergeRows(spec.checks, runPracticeChecks(spec)).find(row => row.text.includes("matching VPN"));
  assert.match(vpn.hint, /show running-config.*HQ.*Diffie-Hellman number/i);
  assert.match(vpn.hint, /shared key/i);
  assert.doesNotMatch(vpn.hint, /group 14|Office-Link-16/i);
});

test("the print shop goal leaves the fault locations open", async () => {
  const {readFile} = await import("node:fs/promises");
  const guide = await readFile(new URL("../../docs/labs/net-03-fix-vlan-and-dns-faults.md", import.meta.url), "utf8");
  const goal = guide.split("\n\n")[2];
  assert.ok(goal?.trim());
  assert.doesNotMatch(goal, /access ports|trunk|name server/i);
});
