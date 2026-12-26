const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true});

export const FLASH_CAPACITY = 64 * 1024 * 1024;
// Files are kept in plain objects, where a key called __proto__ would vanish.
export const validFileName = name => typeof name === "string" && /^[A-Za-z0-9._-]{1,255}$/.test(name) && ![".", "..", "__proto__"].includes(name);
export const fileSize = file => typeof file === "string" ? encoder.encode(file).length : file.size ?? file.hex.length / 2;
export const validFile = file => typeof file === "string" ? fileSize(file) <= FLASH_CAPACITY :
  !!file && typeof file === "object" && Object.keys(file).length === 1 &&
  ((Number.isInteger(file.size) && file.size >= 0 && file.size <= FLASH_CAPACITY) ||
    (typeof file.hex === "string" && file.hex.length <= FLASH_CAPACITY * 2 && file.hex.length % 2 === 0 && !/[^0-9a-f]/i.test(file.hex)));
export const validFiles = files => !!files && typeof files === "object" && !Array.isArray(files) &&
  Object.entries(files).every(([name, file]) => validFileName(name) && validFile(file));

const zeros = "\0".repeat(512);
export function fileReader(file) {
  const text = typeof file === "string" ? encoder.encode(file) : null;
  const size = fileSize(file);
  return offset => {
    const end = Math.min(offset + 512, size);
    if (text) return String.fromCharCode(...text.subarray(offset, end));
    if (file.hex !== undefined) {
      let block = "";
      for (let i = offset; i < end; i++) block += String.fromCharCode(parseInt(file.hex.slice(i * 2, i * 2 + 2), 16));
      return block;
    }
    return zeros.slice(0, end - offset);
  };
}

export function receivedFile(blocks, size) {
  if (!blocks.some(s => /[^\0]/.test(s))) return size ? {size} : "";
  const bytes = Uint8Array.from(blocks.join(""), c => c.charCodeAt(0));
  try { return decoder.decode(bytes); }
  catch {
    const hex = [...Array(256)].map((_, n) => n.toString(16).padStart(2, "0"));
    return {hex: blocks.map(block => Array.from(block, c => hex[c.charCodeAt(0)]).join("")).join("")};
  }
}

export function flashFiles(node) {
  if (node.flash !== undefined) return node.flash;
  if (node.kind === "router") return {[(node.model === "R1941" ? "c1900" : "c2900") + "-universalk9-mz.SPA.151-4.M4.bin"]: {size: 12 * 1024 * 1024}};
  if (node.kind === "switch") return {[node.model === "L3-24" ? "c3560-ipservicesk9-mz.150-2.SE4.bin" : "c2960-lanbasek9-mz.150-2.SE4.bin"]: {size: 12 * 1024 * 1024}};
  return {};
}
