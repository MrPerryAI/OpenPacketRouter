import {validFile, validFileName, validFiles, fileReader, fileSize, receivedFile} from "./files.js";
import {resolve} from "./apps.js";
import {ipToInt} from "./addr.js";
import {connectStream, listenStream, unlistenStream, streamEvents, runStream} from "./stream.js";

export const servicePassword = value => typeof value === "string" && /^[\x21-\x7e]{1,128}$/.test(value);
export const ftpUser = value => typeof value === "string" && /^[a-zA-Z0-9._-]{1,64}$/.test(value);
// What an account may do. An account with no list of its own has every right.
export const FTP_RIGHTS = ["read", "write", "delete", "rename", "list"];
export const accountRights = (config, user) => Object.hasOwn(config.rights || {}, user) ? config.rights[user] : FTP_RIGHTS;
const validRights = (config) => config.rights === undefined || (!!config.rights && typeof config.rights === "object" && !Array.isArray(config.rights) &&
  Object.entries(config.rights).every(([user, list]) => Object.hasOwn(config.users, user) && Array.isArray(list) &&
    new Set(list).size === list.length && list.every(right => FTP_RIGHTS.includes(right))));
export const validFtp = config => config && Object.keys(config).every(key => ["users", "files", "rights"].includes(key)) &&
  config.users && typeof config.users === "object" && !Array.isArray(config.users) &&
  Object.entries(config.users).every(([user, password]) => ftpUser(user) && servicePassword(password)) &&
  (config.files === undefined || validFiles(config.files)) && validRights(config);

const addressPort = (address, port) => [...address.split("."), port >> 8, port & 255].join(",");
function parseAddressPort(text) {
  const parts = text.split(",");
  if (parts.length !== 6 || parts.some(part => !/^\d{1,3}$/.test(part) || +part > 255)) return {};
  const numbers = parts.map(Number);
  return {address: numbers.slice(0, 4).join("."), port: numbers[4] * 256 + numbers[5]};
}
function writeFile(stream, file) {
  const read = fileReader(file), length = fileSize(file);
  // Fill each TCP write with a bounded chunk of bytes, including binary files.
  for (let offset = 0; offset < length;) {
    const blocks = [];
    for (let i = 0; i < 32 && offset < length; i++, offset += 512) blocks.push(read(offset));
    stream.write(blocks.join(""));
  }
}

export const ftpFiles = node => node.ftpFiles ??= new Map(Object.entries(node.services.ftp.files || {}));
export const ftpDownloads = node => node.ftpDownloads ??= new Map();

function ftpServer(control, config) {
  const files = ftpFiles(control.node);
  let user, signedIn = false, passive, active, data, transfer, renaming;
  const may = right => accountRights(config, user).includes(right);
  const denied = () => reply("550 Permission denied");
  const reply = line => control.write(line + "\r\n");
  function clearData() {
    if (passive) unlistenStream(control.node, passive);
    passive = active = data = transfer = undefined;
  }
  function cleanup() {
    data?.close();
    clearData();
  }
  function moveData() {
    if (!data || !transfer || data.conn.state !== "ESTABLISHED" || transfer.started) return;
    transfer.started = true;
    if (transfer.command === "STOR") return;
    writeFile(data, transfer.file);
    data.close();
  }
  const handlers = {
    open(stream) { data = stream; moveData(); },
    data(stream, bytes) { if (transfer?.command === "STOR") transfer.blocks.push(bytes); },
    eof() {
      if (!transfer?.started) return;
      if (transfer.command === "STOR") {
        const bytes = transfer.blocks.reduce((total, block) => total + block.length, 0);
        files.set(transfer.name, receivedFile(transfer.blocks, bytes));
      }
      reply("226 Transfer complete");
      clearData();
    },
    fail() { reply("425 Data connection failed"); clearData(); },
  };
  function command(line) {
    const [verb] = line.split(" "), arg = line.slice(verb.length + 1);
    switch (verb.toUpperCase()) {
      case "USER": user = arg; signedIn = false; return reply("331 Password required");
      case "PASS":
        signedIn = Object.hasOwn(config.users, user) && config.users[user] === arg;
        return reply(signedIn ? "230 Signed in" : "530 Sign-in failed");
      case "QUIT": cleanup(); reply("221 Goodbye"); return control.close();
    }
    if (!signedIn) return reply("530 Sign in first");
    const from = renaming;
    renaming = undefined;   // RNTO must follow its RNFR
    switch (verb.toUpperCase()) {
      case "TYPE": return reply(/^[IA]$/.test(arg) ? "200 Transfer type set" : "504 Transfer type unavailable");
      case "PASV":
        cleanup();
        passive = control.node.nextPort++;
        listenStream(control.node, passive, handlers, conn => {
          if (conn.raddr !== control.peer || conn.laddr !== control.local) return false;
          unlistenStream(control.node, conn.lport);
          return true;
        });
        return reply(`227 Entering Passive Mode (${addressPort(control.local, passive)})`);
      case "PORT": {
        cleanup();
        const target = parseAddressPort(arg);
        if (target.address !== control.peer || target.port < 1024) return reply("501 Invalid data endpoint");
        active = target.port;
        return reply("200 Data endpoint accepted");
      }
      case "NLST": case "RETR": case "STOR": {
        if (transfer) return reply("425 Transfer already in progress");
        if (!passive && !active) return reply("425 Choose a data endpoint first");
        const op = verb.toUpperCase();
        if (!may({NLST: "list", RETR: "read", STOR: "write"}[op])) { cleanup(); return denied(); }
        if (op !== "NLST" && (!validFileName(arg) || (op === "RETR" && !files.has(arg)))) {
          cleanup();
          return reply("550 File unavailable");
        }
        const file = op === "NLST" ? [...files.keys()].sort().map(name => name + "\r\n").join("") : files.get(arg);
        transfer = {command: op, name: arg, file, blocks: []};
        reply("150 Opening data connection");
        if (active) data = connectStream(control.node, control.peer, active, handlers, {address: control.local, port: 20});
        moveData();
        return;
      }
      case "DELE":
        if (!may("delete")) return denied();
        return reply(files.delete(arg) ? "250 File deleted" : "550 Delete failed");
      case "RNFR":
        if (!may("rename")) return denied();
        if (!files.has(arg)) return reply("550 File unavailable");
        renaming = arg;
        return reply("350 Ready for the new name");
      case "RNTO": {
        if (!may("rename")) return denied();
        if (from === undefined) return reply("503 Send RNFR first");
        if (!validFileName(arg) || !files.has(from)) return reply("550 Rename failed");
        const file = files.get(from);
        files.delete(from);
        files.set(arg, file);
        return reply("250 File renamed");
      }
      default: return reply("502 Command unavailable");
    }
  }
  return {
    open() { reply("220 FTP ready"); },
    data(stream, text) { for (const line of stream.lines(text)) { if (stream.closed) break; command(line); } },
    eof: cleanup, fail: cleanup,
  };
}

export function acceptFtp(conn) {
  let handlers;
  conn.onEvent = streamEvents(conn, {
    open(stream) { handlers = ftpServer(stream, conn.node.services.ftp); handlers.open(); },
    data(...args) { handlers?.data(...args); },
    eof() { handlers?.eof(); },
    fail() { handlers?.fail(); },
  });
  return true;
}

// Keep the control socket between turns. Only the current turn owns data
// sockets and reply handlers. As in real FTP, PASS crosses the network as readable text.
export function openFtp(net, src, dst) {
  const target = resolve(net, src, dst);
  if (!target.ok) return target;
  try { ipToInt(target.address); } catch { return {ok: false, error: "Use an IPv4 address or host name"}; }
  const node = net.node(src);
  let control, current, result;
  const finish = value => { result ??= value; };
  const lost = error => {
    control?.abort();
    return {ok: false, lost: true, error};
  };
  function turn(start) {
    result = null;
    const sockets = [];
    const connect = (port, events) => {
      const socket = connectStream(node, target.address, port, events);
      if (socket) sockets.push(socket);
      return socket;
    };
    start(connect);
    if (!result) net.run(net.time + 10, () => result);
    current = null;
    if (!result && sockets.length && !control.closed) result = {ok: false, dataFailed: true, error: "Connection timed out"};
    if (!result?.ok) for (const socket of sockets) if (!socket.closed) socket.abort();
    if (!result) return lost("Connection timed out");
    if (!result.ok && !result.dataFailed && !/^(425|426|530|550) /.test(result.error)) return lost(result.error);
    return result;
  }
  const events = {
    data(stream, text) { current?.data(stream, text); },
    fail(stream, error) { finish({ok: false, error}); },
    eof() { finish({ok: false, error: "Connection closed"}); },
  };
  function exchange(command, expected) {
    if (control?.closed) return lost("Connection closed");
    if (/[\r\n]/.test(command)) return lost("Enter one line at a time");
    return turn(() => {
      current = {data(stream, text) {
        for (const line of stream.lines(text)) finish(line.startsWith(expected + " ") ? {ok: true, message: line} : {ok: false, error: line});
      }};
      if (command) control.write(command + "\r\n");
      else control = connectStream(node, target.address, 21, events);
    });
  }
  const welcome = exchange("", 220);
  if (!welcome.ok) return welcome;
  return {...welcome, close() { if (!control.closed) control.close(); },
    send(a) {
      if (control.closed) return lost("Connection closed");
      if (a.operation === "user") return exchange("USER " + a.user, 331);
      if (a.operation === "pass") return exchange("PASS " + a.password, 230);
      if (a.operation === "quit") return exchange("QUIT", 221);
      return transfer(net, {...a, src, dst, mode: "passive"}, handlers => turn(connect => {
        current = handlers({node, connect, finish, cleanup() {}});
        current.open(control);
        control.write("TYPE I\r\n");
      }));
    }};
}

export function ftpAction(net, a) {
  return transfer(net, a);
}

function transfer(net, a, reuse) {
  const node = net.node(a.src);
  const local = ftpDownloads(node);
  // A file fetched since the project was opened is newer than the one saved with it.
  const uploadFile = a.file ?? local.get(a.name) ?? net.spec?.nodes.find(n => n.name === a.src)?.pcFiles?.[a.name];
  if ((!reuse && (!ftpUser(a.user) || !servicePassword(a.password))) || !["active", "passive"].includes(a.mode) ||
      !["ls", "get", "put", "delete", "rename"].includes(a.operation) || (a.operation !== "ls" && !validFileName(a.name)) ||
      (a.operation === "rename" && !validFileName(a.to)) ||
      (a.file !== undefined && !validFile(a.file))) return {ok: false, error: "Invalid FTP request"};
  if (a.operation === "put" && !validFile(uploadFile)) return {ok: false, error: "File unavailable on this device"};
  const run = reuse ?? (handlers => runStream(net, a, 21, handlers));
  return run(({node, connect, finish, cleanup}) => {
    const commands = reuse ? [] : [`USER ${a.user}`, `PASS ${a.password}`, "TYPE I"];
    const codes = [], blocks = [];
    const operation = {ls: "NLST", get: `RETR ${a.name}`, put: `STOR ${a.name}`, delete: `DELE ${a.name}`, rename: `RNFR ${a.name}`}[a.operation];
    const onControl = ["delete", "rename"].includes(a.operation);   // no data connection
    let control, listener, data, refused, preliminary = false, complete = false, ended = false;
    function fail(error) { finish({ok: false, error, codes}); }
    function success() {
      if (reuse) report();
      else control.write("QUIT\r\n");
    }
    function report() {
      const bytes = blocks.reduce((total, block) => total + block.length, 0);
      if (a.operation === "ls") finish({ok: true, names: blocks.join("").split("\r\n").filter(Boolean), codes});
      else if (a.operation === "get") {
        const file = receivedFile(blocks, bytes);
        local.set(a.name, file);
        finish({ok: true, file, bytes, codes});
      }
      else if (onControl) finish({ok: true, codes});
      else finish({ok: true, bytes: fileSize(uploadFile), codes});
    }
    function done() {
      if (complete && ended) success();
    }
    function upload() {
      if (a.operation === "put" && preliminary && data && !data.closed) {
        writeFile(data, uploadFile);
        data.close();
      }
    }
    const dataHandlers = {
      open(stream) {
        data = stream;
        upload();
        if (a.mode === "passive") control.write(operation + "\r\n");
      },
      data(stream, bytes) { blocks.push(bytes); },
      eof() { ended = true; done(); },
      fail(stream, error) { if (reuse) finish({ok: false, dataFailed: true, error, codes}); else fail(error); },
    };
    cleanup(() => { if (listener) unlistenStream(node, listener); });
    return {
      open(stream) { control = stream; },
      data(stream, text) {
        for (const line of stream.lines(text)) {
          const code = Number(line.slice(0, 3));
          codes.push(code);
          if (refused && code === 221) return fail(refused);
          if (code === 530 || code === 550) { if (reuse) return fail(line); refused = line; stream.write("QUIT\r\n"); continue; }   // like ftplib, say goodbye after a refusal
          if (code >= 400) return fail(line);
          if (commands.length) stream.write(commands.shift() + "\r\n");
          else if (code === 200 && codes.length === (reuse ? 1 : 4)) {
            if (onControl) stream.write(operation + "\r\n");
            else if (a.mode === "passive") stream.write("PASV\r\n");
            else {
              listener = node.nextPort++;
              listenStream(node, listener, {...dataHandlers, open(data) {
                cleanup(() => data.closed || data.close());
                dataHandlers.open(data);
              }}, conn => conn.raddr === stream.peer && conn.laddr === stream.local);
              stream.write(`PORT ${addressPort(stream.local, listener)}\r\n`);
            }
          } else if (code === 227) {
            const {port} = parseAddressPort(/\(([^)]+)\)/.exec(line)?.[1] ?? "");
            if (!port) return fail("Invalid passive data endpoint");
            connect(port, dataHandlers);
          } else if (code === 200) stream.write(operation + "\r\n");
          else if (code === 350) stream.write(`RNTO ${a.to}\r\n`);
          else if (code === 250) success();
          else if (code === 150) { preliminary = true; upload(); }
          else if (code === 226) { complete = true; done(); }
          else if (code === 221) {
            report();
          }
        }
      },
      eof() { if (!complete) fail("FTP connection closed before the transfer finished"); },
      fail(stream, error) { fail(error); },
    };
  });
}
