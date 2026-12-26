import {readFileSync, readdirSync} from "node:fs";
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

test("desktop shows every bundled Studio picture with links disabled", async () => {
  const {readFileSync} = await import("node:fs");
  const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
  const md = read("docs/studio-guide.md");
  const main = {};
  const script = read("desktop/src/ui/guide.js").replace('import {renderGuide} from "/guide-renderer.js";', "");
  const AsyncFunction = Object.getPrototypeOf(async function() {}).constructor;
  await new AsyncFunction("renderGuide", "location", "document", "fetch", script)(
    renderGuide, {search:"?guide=studio-guide"}, {querySelector: () => main}, url => {
      assert.equal(url, "/markdown/studio-guide.md");
      return {ok:true, text: () => md};
    });
  const pictures = [...md.matchAll(/!\[.*?\]\((.*?)\)/g)].map(m => m[1]);
  assert.ok(pictures.length >= 8);
  assert.deepEqual([...main.innerHTML.matchAll(/<img src="([^"]+)"/g)].map(m => m[1]), pictures);
  assert.doesNotMatch(main.innerHTML, /<a /);
});

test("each command uses its own source, including an explicit group", () => {
  const html = renderGuide("On A run `show vlan`, then run `ping x` from B. Try `ping y` from both PCs. On A read `show ports`.", ["A", "B"], "A");
  assert.deepEqual([...html.matchAll(/data-device="(.*?)"/g)].map(m => m[1]), ["A","B","A"]);
});


function* guides() {
  const root = new URL("../../", import.meta.url);
  const read = file => readFileSync(new URL(file, root), "utf8");
  for (const file of readdirSync(new URL("docs/labs/", root)).sort()) {
    if (!file.endsWith(".md") || ["README.md", "task-coverage.md"].includes(file)) continue;
    const lab = file.slice(0, -3);
    const spec = JSON.parse(read(`examples/${lab}/spec.json`));
    const {nodes} = spec;
    const first = nodes.find(n => n.kind === "router") ?? nodes.find(n => n.kind !== "switch");
    const html = renderGuide(read("docs/labs/" + file), nodes.map(n => n.name), first?.name);
    yield {lab, spec, html};
  }
}

test("student command buttons across all lab guides match the reviewed devices", () => {
  const actual = {};
  for (const {lab, html} of guides()) {
    // In reading order, including commands with no button (null) and buttons in code blocks.
    const commands = html.matchAll(/<code>(?:show|ping|traceroute) [^<]*<\/code>(?: <button [^>]*data-device="([^"]+)")?|<button [^>]*data-device="([^"]+)"/g);
    actual[lab] = Array.from(commands, ([,inline,block]) => inline ?? block ?? null);
  }
  assert.deepEqual(actual, JSON.parse(readFileSync(new URL("./guide-buttons.json", import.meta.url), "utf8")));
});

test("every guide button runs a command its device recognizes", async () => {
  const {loadDefs, freshBackend, applyAnswer, applyConfig} = await import("../../tools/ccna-labs/lib.mjs");
  const {engineBackend} = await import("../../cli/src/backends/engine.js");
  const {createSession} = await import("../../cli/src/index.js");
  const defs = new Map((await loadDefs()).map(def => [def.id, def]));
  const failures = [];
  for (const {lab, spec, html} of guides()) {
    const buttons = [...html.matchAll(/data-device="([^"]+)" data-cmd="([^"]+)"/g)];
    if (!buttons.length) continue;
    const def = defs.get(lab);
    const backend = def ? freshBackend(def, spec) : engineBackend(spec);
    if (def) assert.deepEqual(applyAnswer(def, backend).refused, [], lab);
    if (def?.finish) assert.deepEqual(applyConfig(def.finish, backend).refused, [], lab);
    // Dispatch probes as in a live console. Recognition is immediate, even
    // when waiting for a reply would run a broadcast storm (loop-no-stp).
    backend.setRealtime(true);
    backend.network();
    for (const [, device, command] of buttons) {
      const session = createSession(backend, device);
      session.onMessage(() => {});
      session.exec("enable");
      const {output} = session.exec(command);
      session.abort();
      session.close();
      if (/Invalid input|unknown command/i.test(output)) failures.push({lab, device, command});
    }
  }
  assert.deepEqual(failures, []);
});
