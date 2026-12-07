import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {reload} from "./helpers.js";

const lab = () => JSON.parse(readFileSync(new URL("../../examples/tftp-backup/spec.json", import.meta.url)));
const host = "198.51.100.10";
const url = `tftp://${host}/`;
const image = "c2900-training-update.bin";
const setup = () => {
  const b = engineBackend(lab());
  return {b, s: createSession(b, "R1", {mode: "priv"})};
};
const exec = (s, ...lines) => {
  let output;
  for (const line of lines) {
    ({output} = s.exec(line));
    assert.doesNotMatch(output, /^%/m, line);
  }
  return output;
};

test("prompted backup uploads real commands, and restore merges commands", () => {
  const {b, s} = setup();
  exec(s, "copy running-config tftp:");
  assert.match(s.prompt(), /TFTP server address/);
  exec(s, host);
  assert.match(s.prompt(), /Destination file name/);
  assert.match(exec(s, "backup.cfg"), /Copied \d+ bytes/);
  assert.match(b.spec().nodes[2].services.tftp.files["backup.cfg"], /description Uplink to R2/);
  exec(s, "erase startup-config", "configure terminal", "banner motd #Lab router#", "interface eth0", "no description", "end");
  assert.doesNotMatch(exec(s, "show running-config"), /description Uplink/);
  exec(s, "copy tftp: running-config", host);
  assert.match(s.prompt(), /Source file name/);
  exec(s, "backup.cfg");
  const restored = exec(s, "show running-config");
  assert.match(restored, /description Uplink to R2/);
  assert.match(restored, /Lab router/);
  assert.equal(b.spec().nodes[0].startupConfig, null);
});

test("copy to startup replaces the saved file and leaves the running settings in place", () => {
  const {b, s} = setup();
  exec(s, `copy startup-config ${url}old.cfg`);
  exec(s, "configure terminal", "interface eth0", "description Changed", "end", "write memory");
  exec(s, `copy ${url}old.cfg startup-config`);
  assert.match(exec(s, "show running-config"), /description Changed/);
  assert.match(exec(s, "show startup-config"), /description Uplink to R2/);
  assert.equal(b.spec().nodes[0].startupConfig.node.shutdown, undefined);
  exec(s, "copy startup-config tftp:", host, "restored.cfg");
  assert.match(b.spec().nodes[2].services.tftp.files["restored.cfg"], /description Uplink to R2/);
  assert.match(reload(s), /Reloaded/);
  exec(s, "enable");
  assert.match(exec(s, "show running-config"), /description Uplink to R2/);
});

test("flash files survive a project reopen and reload and can be uploaded or deleted", () => {
  const {b, s} = setup();
  assert.match(exec(s, `copy ${url}${image} flash:`), /Copied 1536 bytes/);
  assert.deepEqual(s.exec("dir flash: | json").json.files.at(-1), {name: image, bytes: 1536});
  const restored = engineBackend(JSON.parse(JSON.stringify(b.exportSpec())));
  const cli = createSession(restored, "R1", {mode: "priv"});
  reload(cli);
  exec(cli, "enable");
  assert.match(exec(cli, "show flash:"), /c2900-training-update.bin/);
  exec(cli, "copy flash: tftp:", image, host, "upload.bin");
  assert.deepEqual(restored.spec().nodes[2].services.tftp.files["upload.bin"], {size: 1536});
  exec(cli, `delete flash:${image}`);
  assert.doesNotMatch(exec(cli, "dir flash:"), /c2900-training-update.bin/);
  assert.doesNotMatch(exec(cli, "show running-config"), /flash:/);
});

test("a switch can copy files from its SVI", () => {
  const top = lab();
  top.nodes = [
    {name: "SW", kind: "switch", vlans: {p1: {access: 1}}, ifaces: {vlan1: "198.51.100.2/24"}},
    top.nodes[2],
  ];
  delete top.nodes[1].gw;
  top.links = [["SW:p1", "SRV:eth0"]];
  const s = createSession(engineBackend(top), "SW", {mode: "priv"});
  assert.match(exec(s, "dir flash:"), /c2960/);
  assert.match(exec(s, `copy ${url}${image} flash:renamed.bin`), /Copied 1536 bytes/);
  assert.match(exec(s, `copy flash:renamed.bin ${url}switch-upload.bin`), /Copied 1536 bytes/);
});

test("server files can be configured and disabling TFTP keeps them", () => {
  const {b, s} = setup();
  const server = createSession(b, "SRV", {mode: "config"});
  const file = "A file with spaces and café\n";
  exec(server, `tftp file 01.txt ${encodeURIComponent(JSON.stringify(file))}`, "no service tftp");
  assert.match(s.exec(`copy ${url}01.txt flash:`).output, /timed out/i);
  exec(server, "service tftp");
  assert.match(exec(s, `copy ${url}01.txt flash:`), /Copied/);
  assert.equal(b.spec().nodes[0].flash["01.txt"], file);
  exec(server, "no tftp file 01.txt");
  assert.match(s.exec(`copy ${url}01.txt flash:`).output, /file not found/i);
  assert.equal(b.spec().nodes[0].flash["01.txt"], file);
});

test("an invalid downloaded configuration does not partially change the device", () => {
  const {b, s} = setup();
  const server = createSession(b, "SRV", {mode: "config"});
  const file = "hostname Replaced\ndo erase startup-config\n";
  exec(server, `tftp file invalid.cfg ${encodeURIComponent(JSON.stringify(file))}`);
  const before = b.spec().nodes[0];
  assert.match(s.exec(`copy ${url}invalid.cfg running-config`).output, /line 2/);
  assert.match(s.exec(`copy ${url}invalid.cfg startup-config`).output, /line 2/);
  assert.deepEqual(b.spec().nodes[0], before);
});
