// "Equivalent commands" never shows a password, key or passphrase. Every command the CLI has is tried, so a new one that
// takes a secret fails here until studio/src/secrets.js hides it.
import test from "node:test";
import assert from "node:assert/strict";
import {DEFINITIONS} from "../../cli/src/index.js";
import {maskSecrets} from "../../studio/src/secrets.js";

const SECRET = "Zz9-hidden";
const AFTER = /^(password|secret|psk|wpa2-psk|pre-shared-key|authentication-key|md5|community|key)$/;
const NAMED = /^(PASSWORD|PASSPHRASE|SECRET|KEY)$/;
const NOT_SECRET = /^(no )?tunnel key\b/;   // a GRE key is a tunnel's number, shown in every capture
const commands = DEFINITIONS.flatMap(d => d.commands || [d]).map(c => c.syntax).filter(s => s && !NOT_SECRET.test(s));

/** The command with the secret typed into each place that takes one; null when it takes none. */
function filled(syntax) {
  const words = syntax.split(" ");
  let found = false;
  const line = words.map((w, i) => {
    if (w !== w.toUpperCase() || !/[A-Z]/.test(w)) return w;
    const before = /^(7|digest)$/.test(words[i - 1]) ? words[i - 2] : words[i - 1];
    if (!NAMED.test(w) && !AFTER.test(before ?? "") && !/^snmp-server user /.test(syntax)) return "x1";
    found = true;
    return SECRET;
  }).join(" ");
  return found ? line : null;
}

test("no command that takes a secret shows it", () => {
  const tried = commands.map(filled).filter(Boolean);
  assert.ok(tried.length > 30, `${tried.length} commands take a secret`);
  assert.deepEqual(tried.filter(line => maskSecrets(line).includes(SECRET)), []);
});

test("a passphrase with spaces is hidden whole, and the rest of the line is kept", () => {
  assert.equal(maskSecrets("wifi ssid Workshop-IoT psk bright-porch-24"), "wifi ssid Workshop-IoT psk ••••");
  assert.equal(maskSecrets("wlan security wpa2-psk let me in"), "wlan security wpa2-psk ••••");
  assert.equal(maskSecrets("crypto isakmp key Zz9 address 10.0.0.1"), "crypto isakmp key •••• address 10.0.0.1");
  assert.equal(maskSecrets("iot login lamp Zz9"), "iot login lamp ••••");
});

test("lines with no secret are left as typed", () => {
  for (const line of ["no mqtt user lamp", "crypto key generate rsa", "tunnel key 5", "no ip ospf message-digest-key 1", "service password-encryption", "ip address 10.0.0.1/24", "iot broker 10.0.0.1", "mqtt rule a/b = on send off c/set"])
    assert.equal(maskSecrets(line), line);
});
