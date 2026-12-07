import {files} from "./engine-modules.js";
import {isIp} from "./types.js";

export function copyQuestion(copy) {
  if (copy.local === "flash:" && !copy.download && !copy.localName) return "Source file in flash: ";
  if (!copy.host) return "TFTP server address: ";
  if (!copy.name) {
    const hint = copy.download ? "" : ` [${copy.localName || copy.local}]`;
    return `${copy.download ? "Source" : "Destination"} file name${hint}: `;
  }
  return null;
}

export function copyRequest(from, to) {
  const download = /^tftp:/i.test(from);
  const remote = download ? from : to, localRef = download ? to : from;
  const url = /^tftp:\/\/([^/]+)\/(.+)$/i.exec(remote);
  const [local, localName] = /^flash:/i.test(localRef) ? ["flash:", localRef.slice(6)] : [localRef.toLowerCase(), ""];
  if (url && (!isIp(url[1]) || !files.validFileName(url[2]))) throw new Error("Use a TFTP URL such as tftp://192.0.2.10/backup.cfg");
  return {download, local, localName, host: url?.[1], name: url?.[2]};
}

export function answerCopy(copy, answer) {
  if (copy.local === "flash:" && !copy.download && !copy.localName) {
    if (!files.validFileName(answer)) throw new Error("Enter a file name in flash");
    copy.localName = answer;
  } else if (!copy.host) {
    if (!isIp(answer)) throw new Error("Enter the server's IPv4 address");
    copy.host = answer;
  } else {
    const name = answer || (!copy.download && (copy.localName || copy.local));
    if (!files.validFileName(name)) throw new Error("Enter a file name");
    copy.name = name;
  }
}
