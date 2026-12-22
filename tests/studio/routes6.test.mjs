import test from "node:test";
import assert from "node:assert/strict";
import * as editor from "../../studio/src/editor.js";

test("the IPv6 route editor preserves the exit and optional distance for add and remove", () => {
  assert.equal(editor.route6Command(["::/0", "fe80::1", 20, "eth0"]), "ipv6 route ::/0 eth0 fe80::1 20");
  assert.equal(editor.route6Command(["::/0", "fe80::1", null, "eth1"], true), "no ipv6 route ::/0 eth1 fe80::1");
  assert.equal(editor.route6Command(["::/0", "2001:db8::1"]), "ipv6 route ::/0 2001:db8::1");
});
