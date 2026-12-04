import {execFileSync} from "node:child_process";
import fs from "node:fs";
import {createRequire} from "node:module";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";

const require = createRequire(import.meta.url);
const build = fileURLToPath(new URL("../build/", import.meta.url));
const source = path.join(build, "icon.svg");
const png = path.join(build, "icon.png");
const tmp = fs.mkdtempSync(path.join(tmpdir(), "opr-icons-"));

function tool(command, args) { execFileSync(command, args, {stdio: "inherit"}); }
function resize(size, output) { tool("sips", ["-z", String(size), String(size), png, "--out", output]); }

try {
  const {chromium} = require("playwright");
  const browser = await chromium.launch({args: process.platform === "darwin" ? ["--single-process"] : []});
  try {
    const page = await browser.newPage({viewport: {width: 1024, height: 1024}});
    await page.goto(pathToFileURL(source).href);
    await page.screenshot({path: png, omitBackground: true});
  } finally { await browser.close(); }
  const imagesBySize = new Map();
  function imageAt(size) {
    if (!imagesBySize.has(size)) {
      const file = path.join(tmp, `${size}.png`);
      if (size === 1024) return fs.readFileSync(png);
      resize(size, file);
      imagesBySize.set(size, fs.readFileSync(file));
    }
    return imagesBySize.get(size);
  }

  // PNG-backed ICNS records, including the Retina variants.
  const chunks = Object.entries({
    icp4: 16, icp5: 32, icp6: 64, ic07: 128, ic08: 256, ic09: 512, ic10: 1024,
    ic11: 32, ic12: 64, ic13: 256, ic14: 512,
  }).map(([type, size]) => {
    const image = imageAt(size);
    const header = Buffer.alloc(8);
    header.write(type);
    header.writeUInt32BE(header.length + image.length, 4);
    return Buffer.concat([header, image]);
  });
  const icns = Buffer.alloc(8);
  icns.write("icns");
  icns.writeUInt32BE(icns.length + chunks.reduce((length, chunk) => length + chunk.length, 0), 4);
  fs.writeFileSync(path.join(build, "icon.icns"), Buffer.concat([icns, ...chunks]));

  const sizes = [16, 32, 48, 64, 128, 256];
  const header = Buffer.alloc(6 + sizes.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  const images = sizes.map((size, index) => {
    const image = imageAt(size);
    const entry = 6 + index * 16;
    header[entry] = header[entry + 1] = size % 256;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(image.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += image.length;
    return image;
  });
  fs.writeFileSync(path.join(build, "icon.ico"), Buffer.concat([header, ...images]));
} finally { fs.rmSync(tmp, {recursive: true, force: true}); }
