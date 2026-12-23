import {streamEvents, runStream, connectStream} from "./stream.js";
import {udpRequest, dnsId} from "./apps.js";
import {servicePassword} from "./ftp.js";

export const mailAddress = value => typeof value === "string" && /^[\w.+-]+@[\w-]+(?:\.[\w-]+)*$/.test(value);
export const validMail = config => config && Object.keys(config).every(key => key === "users") &&
  config.users && typeof config.users === "object" && !Array.isArray(config.users) &&
  Object.entries(config.users).every(([user, password]) => mailAddress(user) && servicePassword(password));

const encoder = new TextEncoder(), decoder = new TextDecoder();
function wireText(text) {
  const bytes = encoder.encode(text), blocks = [];
  for (let i = 0; i < bytes.length; i += 4096) blocks.push(String.fromCharCode(...bytes.subarray(i, i + 4096)));
  return blocks.join("");
}
const decode = text => decoder.decode(Uint8Array.from(text, char => char.charCodeAt(0)));
const dotBlock = text => text.replace(/^\./gm, "..") + "\r\n.\r\n";
const undot = line => line.startsWith("..") ? line.slice(1) : line;
const inboxes = node => node.mailboxes ??= new Map();

function smtpServer(s) {
  const users = s.node.services.mail.users;
  let greeted = false, from, recipients = [], body;
  // Mail for another domain is handed on only for this server's own users, and only when it has a name server to ask where to.
  const forwards = address => Object.hasOwn(users, from) && !Object.keys(users).some(u => domainOf(u) === domainOf(address)) && s.node.nameServers?.().length > 0;
  const reply = text => s.write(text + "\r\n");
  function reset() { from = undefined; recipients = []; body = undefined; }
  return {
    open() { reply("220 Mail service ready"); },
    data(stream, text) {
      for (const line of stream.lines(text)) {
        if (stream.closed) return;
        if (body) {
          if (line !== ".") { body.push(undot(line)); continue; }
          const message = body.join("\r\n");
          for (const address of new Set(recipients)) {
            if (!Object.hasOwn(users, address)) { forwardMail(s.node, from, address, message); continue; }
            const boxes = inboxes(s.node);
            if (!boxes.has(address)) boxes.set(address, []);
            boxes.get(address).push(message);
          }
          reset();
          reply("250 Message accepted");
          continue;
        }
        const [word] = line.split(" "), arg = line.slice(word.length + 1);
        switch (word.toUpperCase()) {
          case "HELO": case "EHLO": greeted = true; reset(); reply("250 Hello"); break;
          case "MAIL": {
            const address = /^FROM:<([^>]+)>$/i.exec(arg)?.[1];
            if (!greeted) reply("503 Send HELO first");
            else if (!mailAddress(address)) reply("501 Invalid sender");
            else { reset(); from = address; reply("250 Sender accepted"); }
            break;
          }
          case "RCPT": {
            const address = /^TO:<([^>]+)>$/i.exec(arg)?.[1];
            if (!from) reply("503 Set the sender first");
            else if (!Object.hasOwn(users, address) && !forwards(address)) reply("550 Mailbox unavailable");
            else { recipients.push(address); reply("250 Recipient accepted"); }
            break;
          }
          case "DATA":
            if (!recipients.length) reply("503 Set a recipient first");
            else { body = []; reply("354 Send message, ending with a dot on its own line"); }
            break;
          case "RSET": reset(); reply("250 Reset"); break;
          case "QUIT": reply("221 Goodbye"); stream.close(); break;
          default: reply("502 Command unavailable");
        }
      }
    },
  };
}

const domainOf = address => address.slice(address.indexOf("@") + 1).toLowerCase();

/** Put a note in the sender's own mailbox: the message they sent did not get there. */
function returnToSender(node, from, to, message, why) {
  const boxes = inboxes(node);
  if (!boxes.has(from)) boxes.set(from, []);
  const subject = /^Subject: (.*)$/m.exec(message)?.[1]?.trim() ?? "";
  boxes.get(from).push(wireText(`From: postmaster@${domainOf(from)}\r\nTo: ${from}\r\nSubject: Undelivered: ${decode(subject)}\r\n\r\nYour message to ${to} was not delivered: ${why}.`));
}

/** Server to server, after the sender has had its "accepted": ask DNS for the domain's mail servers (MX, else the domain's own
 *  address), then hand the message over with SMTP. It runs on the network's own time, like any other traffic. */
function forwardMail(node, from, to, message) {
  const net = node.net, domain = domainOf(to), server = node.nameServers()[0];
  const fail = why => returnToSender(node, from, to, message, why);
  const ask = (name, type, then) => {
    const answer = reply => then(reply.records ?? []);
    if (node.owns(server) && node.services.dns) return answer(node.dnsAnswer(name, type));
    udpRequest(net, node.name, server, 53, {id: dnsId(net), message: "query", q: name, type}, {timeout: 2, later: r => r.ok ? answer(r.payload) : fail(`the name server ${server} did not answer`)});
  };
  const deliver = hosts => {
    const [host, ...others] = hosts;
    if (!host) return fail(`no mail server was found for ${domain}`);
    ask(host, "A", records => {
      const address = records.find(r => r.type === "A")?.value;
      if (!address) return deliver(others);
      const commands = [`HELO ${domainOf(from)}\r\n`, `MAIL FROM:<${from}>\r\n`, `RCPT TO:<${to}>\r\n`, "DATA\r\n", dotBlock(message), "QUIT\r\n"];
      const expected = [220, 250, 250, 250, 354, 250, 221];
      let done = false;
      const end = why => { if (done) return; done = true; if (why) fail(why); };
      const stream = connectStream(node, address, 25, {
        data(s, text) {
          for (const line of s.lines(text)) {
            if (done) return;
            if (+line.slice(0, 3) !== expected.shift()) { end(`${host} refused it (${line})`); return s.close(); }
            if (commands.length) s.write(commands.shift()); else { end(); s.close(); }
          }
        },
        eof() { end(`${host} closed the connection`); },
        fail(s, error) { end(`${host}: ${error}`); },
      });
      if (!stream) return end(`there is no route to ${host}`);
      net._after(10, () => { if (!done) { end(`${host} did not answer`); stream.abort(); } }, true);
    });
  };
  net._forDevice(node, () => ask(domain, "MX", records => {
    const exchangers = records.filter(r => r.type === "MX").map(r => r.value);
    deliver(exchangers.length ? exchangers : [domain]);
  }));
}

function popServer(s) {
  const users = s.node.services.mail.users;
  let user, messages;
  const reply = text => s.write(text + "\r\n");
  return {
    open() { reply("+OK Mailbox service ready"); },
    data(stream, text) {
      for (const line of stream.lines(text)) {
        if (stream.closed) return;
        const [word] = line.split(" "), arg = line.slice(word.length + 1);
        const command = word.toUpperCase();
        if (command === "QUIT") { reply("+OK Goodbye"); stream.close(); continue; }
        if (!messages) {
          if (command === "USER") { user = arg; reply("+OK Send password"); }
          else if (command === "PASS" && Object.hasOwn(users, user) && users[user] === arg) {
            messages = [...(inboxes(s.node).get(user) || [])];
            reply("+OK Mailbox open");
          } else reply("-ERR Sign-in failed");
          continue;
        }
        const size = text => text.length + 2;
        if (command === "STAT") reply(`+OK ${messages.length} ${messages.reduce((total, message) => total + size(message), 0)}`);
        else if (command === "LIST" && !arg) {
          s.write("+OK Messages\r\n" + messages.map((message, i) => `${i + 1} ${size(message)}\r\n`).join("") + ".\r\n");
        } else if (command === "RETR" && /^[1-9]\d*$/.test(arg) && +arg <= messages.length) {
          s.write("+OK Message follows\r\n" + dotBlock(messages[+arg - 1]));
        } else reply("-ERR Command or message unavailable");
      }
    },
  };
}

export function mailListener(port) {
  const server = port === 25 ? smtpServer : port === 110 ? popServer : null;
  if (!server) return undefined;
  return conn => {
    let handlers;
    conn.onEvent = streamEvents(conn, {
      open(stream) { handlers = server(stream); handlers.open(); },
      data(...args) { handlers.data(...args); },
    });
    return true;
  };
}

export function mailSend(net, a) {
  if (!mailAddress(a.from) || !mailAddress(a.to) || typeof a.subject !== "string" || /[\r\n]/.test(a.subject) ||
      typeof a.body !== "string") return {ok: false, error: "Enter valid sender and recipient addresses, a subject and message text"};
  const message = wireText(`From: ${a.from}\r\nTo: ${a.to}\r\nSubject: ${a.subject}\r\n\r\n${a.body.replace(/\r\n|\r|\n/g, "\r\n")}`);
  return runStream(net, a, 25, ({finish}) => {
    const commands = [`HELO ${a.from.split("@")[1]}\r\n`, `MAIL FROM:<${a.from}>\r\n`, `RCPT TO:<${a.to}>\r\n`, "DATA\r\n", dotBlock(message), "QUIT\r\n"];
    const expected = [220, 250, 250, 250, 354, 250, 221];
    return {
      data(s, text) {
        for (const line of s.lines(text)) {
          if (+line.slice(0, 3) !== expected.shift()) return finish({ok: false, error: line});
          if (commands.length) s.write(commands.shift());
          else finish({ok: true});
        }
      },
      eof() { finish({ok: false, error: "Mail service closed the connection"}); },
      fail(s, error) { finish({ok: false, error}); },
    };
  });
}

function readMessage(wire) {
  const message = decode(wire), split = message.indexOf("\r\n\r\n");
  if (split < 0) return {from: "", subject: "", body: message};
  const headers = Object.fromEntries(message.slice(0, split).split("\r\n").filter(line => line.includes(":")).map(line => {
    const i = line.indexOf(":");
    return [line.slice(0, i).toLowerCase(), line.slice(i + 1).trim()];
  }));
  return {from: headers.from ?? "", subject: headers.subject ?? "", body: message.slice(split + 4).replaceAll("\r\n", "\n")};
}

export function mailReceive(net, a) {
  if (!mailAddress(a.user) || !servicePassword(a.password)) return {ok: false, error: "Enter a mailbox address and password"};
  return runStream(net, a, 110, ({finish}) => {
    let phase = "greeting", count, lines;
    const messages = [];
    function next(s) {
      if (messages.length < count) {
        phase = "retrieve";
        s.write(`RETR ${messages.length + 1}\r\n`);
      } else { phase = "quit"; s.write("QUIT\r\n"); }
    }
    return {
      data(s, text) {
        for (const line of s.lines(text)) {
          if (lines) {
            if (line !== ".") { lines.push(undot(line)); continue; }
            messages.push(readMessage(lines.join("\r\n")));
            lines = undefined;
            next(s);
            continue;
          }
          if (!line.startsWith("+OK")) return finish({ok: false, error: line});
          switch (phase) {
            case "greeting": phase = "user"; s.write(`USER ${a.user}\r\n`); break;
            case "user": phase = "password"; s.write(`PASS ${a.password}\r\n`); break;
            case "password": phase = "count"; s.write("STAT\r\n"); break;
            case "count":
              count = Number(line.split(" ")[1]);
              if (!Number.isSafeInteger(count) || count < 0) return finish({ok: false, error: "Invalid mailbox count"});
              next(s);
              break;
            case "retrieve": lines = []; break;
            case "quit": finish({ok: true, messages}); break;
          }
        }
      },
      eof() { finish({ok: false, error: "Mailbox service closed the connection"}); },
      fail(s, error) { finish({ok: false, error}); },
    };
  });
}
