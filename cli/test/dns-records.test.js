// DNS record types beyond an address: AAAA, CNAME, MX, PTR, TXT, NS; nslookup with a type; mail between servers by MX.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {validateSpec} from "../../engine/src/spec.js";

const host = (name, ip, extra = {}) => ({name, kind: "host", ifaces: {eth0: `10.0.0.${ip}/24`}, nameServer: "10.0.0.53", ...extra});
const spec = () => ({version: 1, nodes: [
  {name: "SW", kind: "switch"},
  {name: "DNS", kind: "server", ifaces: {eth0: "10.0.0.53/24"}, services: {dns: {"web.lan": "10.0.0.80", "mail.a.lan": "10.0.0.25", "mail.b.lan": "10.0.0.26"}, dnsRecords: [
    {name: "www.lan", type: "CNAME", value: "web.lan"},
    {name: "web.lan", type: "AAAA", value: "2001:db8::80"},
    {name: "b.lan", type: "MX", value: "mail.b.lan", priority: 10},
    {name: "b.lan", type: "MX", value: "backup.b.lan", priority: 20},
    {name: "lan", type: "NS", value: "ns.lan"},
    {name: "web.lan", type: "TXT", value: "the class web server"},
    {name: "10.0.0.80", type: "PTR", value: "web.lan"},
  ]}},
  {name: "MailA", kind: "server", ifaces: {eth0: "10.0.0.25/24"}, nameServer: "10.0.0.53", services: {mail: {users: {"ann@a.lan": "pw1"}}}},
  {name: "MailB", kind: "server", ifaces: {eth0: "10.0.0.26/24"}, services: {mail: {users: {"bob@b.lan": "pw2"}}}},
  host("PC", 10),
], links: [["DNS:eth0", "SW:p1"], ["MailA:eth0", "SW:p2"], ["MailB:eth0", "SW:p3"], ["PC:eth0", "SW:p4"]]});

const run = (s, ...lines) => { let r; for (const l of lines) { r = s.exec(l); assert.doesNotMatch(r.output, /^%/m, `${l}\n${r.output}`); } return r; };
const pc = b => createSession(b, "PC", {mode: "priv"});
const look = (b, line) => pc(b).exec(line).output;

test("nslookup asks for one type of record", () => {
  const b = engineBackend(spec());
  assert.match(look(b, "nslookup -type=aaaa web.lan"), /2001:db8::80/);
  assert.match(look(b, "nslookup -type=cname www.lan"), /www\.lan\s+canonical name = web\.lan/);
  const mx = look(b, "nslookup -type=mx b.lan");
  assert.match(mx, /MX preference = 10, mail exchanger = mail\.b\.lan/);
  assert.match(mx, /preference = 20.*backup\.b\.lan/);
  assert.match(look(b, "nslookup -type=ns lan"), /nameserver = ns\.lan/);
  assert.match(look(b, "nslookup -type=txt web.lan"), /text = "the class web server"/);
  assert.match(look(b, "nslookup -type=ptr 10.0.0.80"), /80\.0\.0\.10\.in-addr\.arpa\s+name = web\.lan/);
  assert.match(look(b, "nslookup 10.0.0.80"), /name = web\.lan/);
  assert.match(look(b, "nslookup -type=a www.lan"), /canonical name = web\.lan[\s\S]*10\.0\.0\.80/);
  assert.match(look(b, "nslookup -type=mx web.lan"), /no MX record/);
  assert.match(look(b, "nslookup -type=mx nothing.lan"), /unknown host/);
});

test("an address lookup follows a CNAME, and the capture holds real DNS messages", () => {
  const b = engineBackend(spec());
  const out = look(b, "nslookup www.lan");
  assert.match(out, /Name:\s+web\.lan\nAddress: 10\.0\.0\.80\nAliases: www\.lan/);
  const messages = [];
  b.network().taps = [(node, port, frame) => { if (frame.ip?.udp?.payload?.q) messages.push(frame.ip.udp.payload); }];
  look(b, "nslookup -type=mx b.lan");
  const query = messages.find(m => m.message === "query"), reply = messages.find(m => m.message === "response");
  assert.equal(query.type, "MX");
  assert.equal(reply.id, query.id);
  assert.equal(reply.rcode, "NOERROR");
  assert.equal(reply.answers[0], "b.lan MX 10 mail.b.lan");
  assert.equal(b.run("PC", {do: "ping", dst: "www.lan"}).ok, false, "nobody holds 10.0.0.80");
});

test("mail for another domain is handed to the server its MX record names", () => {
  const b = engineBackend(spec());
  const sent = b.application("PC", {do: "mailSend", dst: "10.0.0.25", from: "ann@a.lan", to: "bob@b.lan", subject: "Hi", body: "Across"});
  assert.equal(sent.ok, true, sent.error);
  b.advance(10);
  const got = b.application("PC", {do: "mailReceive", dst: "10.0.0.26", user: "bob@b.lan", password: "pw2"});
  assert.equal(got.messages?.[0]?.subject, "Hi", JSON.stringify(got));
});

test("mail that cannot be handed on comes back to the sender; strangers cannot relay", () => {
  const b = engineBackend(spec());
  assert.equal(b.application("PC", {do: "mailSend", dst: "10.0.0.25", from: "ann@a.lan", to: "x@nowhere.lan", subject: "Lost", body: "x"}).ok, true);
  b.advance(15);
  const back = b.application("PC", {do: "mailReceive", dst: "10.0.0.25", user: "ann@a.lan", password: "pw1"});
  assert.match(back.messages[0].subject, /Undelivered/);
  assert.match(back.messages[0].body, /x@nowhere\.lan/);
  const stranger = b.application("PC", {do: "mailSend", dst: "10.0.0.25", from: "eve@c.lan", to: "bob@b.lan", subject: "no", body: "x"});
  assert.equal(stranger.ok, false);
});

test("records are set and removed at the command line, shown, saved and reopened", () => {
  const b = engineBackend(spec()), s = createSession(b, "DNS", {mode: "config"});
  run(s, "ip dns record ftp.lan cname web.lan", "ip dns record a.lan mx 5 mail.a.lan", "ip dns record a.lan txt v=spf1 -all",
    "ip dns record 2001:db8::80 ptr web.lan", "ip dns record web.lan aaaa 2001:db8::81", "no ip dns record b.lan mx", "no ip dns record lan ns");
  const again = engineBackend(JSON.parse(JSON.stringify(b.exportSpec())));
  const text = run(createSession(again, "DNS", {mode: "priv"}), "show running-config").output;
  for (const line of ["ip dns record ftp.lan cname web.lan", "ip dns record a.lan mx 5 mail.a.lan", "ip dns record a.lan txt v=spf1 -all", "ip dns record web.lan aaaa 2001:db8::81"])
    assert.ok(text.includes(line + "\n"), line);
  assert.doesNotMatch(text, /b\.lan mx|lan ns /);
  assert.match(run(createSession(again, "DNS", {mode: "priv"}), "show hosts").output, /a\.lan\s+MX\s+5 mail\.a\.lan/);
  assert.match(look(again, "nslookup -type=txt a.lan"), /v=spf1 -all/);
  assert.match(look(again, "nslookup -type=ptr 2001:db8::80"), /ip6\.arpa\s+name = web\.lan/);
  assert.match(s.exec("ip dns record web.lan cname other.lan").output, /^% .*CNAME/);
  assert.match(s.exec("ip dns record ftp.lan txt hello").output, /^% .*CNAME/);
  assert.match(s.exec("ip dns record web.lan ptr a.lan").output, /^% .*address/);
});

test("a live change answers like a freshly built network", () => {
  const b = engineBackend(spec());
  assert.match(look(b, "nslookup -type=txt web.lan"), /class web server/);
  run(createSession(b, "DNS", {mode: "config"}), "no ip dns record web.lan txt", "ip dns record web.lan txt moved");
  assert.match(look(b, "nslookup -type=txt web.lan"), /"moved"/);
});

test("broken project files are refused in plain words", () => {
  const bad = records => { const s = spec(); s.nodes[1].services.dnsRecords = records; return validateSpec(s).errors[0]?.message ?? ""; };
  assert.match(bad("x"), /list/);
  assert.match(bad([{name: "a.lan", type: "SRV", value: "x"}]), /AAAA, CNAME, MX, NS, PTR or TXT/);
  assert.match(bad([{name: "a.lan", type: "AAAA", value: "10.0.0.1"}]), /IPv6/);
  assert.match(bad([{name: "a.lan", type: "MX", value: "m.lan"}]), /preference/);
  assert.match(bad([{name: "web.lan", type: "CNAME", value: "x.lan"}]), /CNAME/);
});
