import test from "node:test";
import assert from "node:assert/strict";
import {renderInstructions} from "../../studio/src/guide.js";

test("instructions keep teacher headings and commands but no active content", () => {
  const html = renderInstructions('## For developers\nOn R `show ip route` `ping X` `traceroute Y`\n<script>alert()</script> ![x](a.png) ![y](https://example.org) [local](file.md) [bad](javascript:x)', [{name:"R", kind:"router"}]);
  assert.match(html, /For developers/);
  assert.equal(html.match(/data-device="R"/g).length, 3);
  assert.doesNotMatch(html, /<script|<img|<a |href=|src=/i);
});

test("instructions cannot reorder commands or run output redirection", () => {
  const html = renderInstructions("`ping \u202ePC2` and `ping PC2 > notes`", [{name:"PC", kind:"host"}]);
  assert.doesNotMatch(html, /\u202e/);
  assert.match(html, /data-cmd="ping PC2"/);
  assert.equal(html.match(/data-cmd=/g).length, 1);
});
