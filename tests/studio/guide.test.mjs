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
