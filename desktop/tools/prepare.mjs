import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {spawnSync} from "node:child_process";

const desktop = fileURLToPath(new URL("../", import.meta.url));
const root = path.resolve(desktop, "..");
const dist = path.join(desktop, "app-dist");

if (!process.argv.includes("--studio-prebuilt")) {
  const npm = process.env.npm_execpath;
  const useShell = !npm && process.platform === "win32";
  const build = spawnSync(npm ? process.execPath : "npm", [...(npm ? [npm] : []), "run", "studio:build"],
    {cwd: root, stdio: "inherit", shell: useShell});
  if (build.error) throw build.error;
  if (build.status !== 0) process.exit(build.status || 1);
}
if (!fs.existsSync(path.join(root, "studio/dist/index.html"))) throw new Error("Build Studio before preparing desktop assets.");
fs.rmSync(dist, {recursive: true, force: true});
fs.mkdirSync(dist, {recursive: true});

function copy(from, to = from) {
  const destination = path.join(dist, to);
  fs.mkdirSync(path.dirname(destination), {recursive: true});
  fs.cpSync(path.join(root, from), destination, {recursive: true, filter: file => path.basename(file) !== ".DS_Store"});
}

copy("studio/dist", "studio");
copy("studio/src/guide.js", "studio/guide-renderer.js");
copy("docs");
for (const dir of ["cli", "engine"]) {
  copy(dir + "/package.json");
  copy(dir + "/src");
}
copy("cli/commands");
copy("LICENSE");
copy("NOTICE");
copy("desktop/node_modules/@xterm/xterm/lib/xterm.mjs", "vendor/xterm.mjs");
copy("desktop/node_modules/@xterm/xterm/css/xterm.css", "vendor/xterm.css");
copy("desktop/node_modules/@xterm/addon-fit/lib/addon-fit.mjs", "vendor/addon-fit.mjs");
const {repository} = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
fs.writeFileSync(path.join(dist, "metadata.json"), JSON.stringify({repository}));
