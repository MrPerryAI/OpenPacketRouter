// Studio build. The page imports the engine (../engine/src) and the CLI (../cli/src) straight from the repository, so Vite
// may read outside studio/ (server.fs.allow). The example labs and lab guides are data the page fetches at run time:
// the dev server serves them from the repository, and the build copies them into dist/.
import {defineConfig} from "vite";
import react from "@vitejs/plugin-react";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const DATA_DIRS = ["examples", "docs/labs"];
const teacherFile = file => path.basename(file).toLowerCase() === "answer.cfg";
const TYPES = {".json": "application/json", ".md": "text/markdown; charset=utf-8"};

function labData() {
  return {
    name: "opr-lab-data",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const p = decodeURIComponent((req.url || "").split("?")[0]).replace(/^\/+/, "");
        if (teacherFile(p)) { res.statusCode = 404; return res.end(); }
        if (!DATA_DIRS.some(d => p.startsWith(d + "/"))) return next();
        const f = path.join(repo, p);
        if (!f.startsWith(repo) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.statusCode = 404; return res.end(); }
        res.setHeader("content-type", TYPES[path.extname(f)] || "application/octet-stream");
        fs.createReadStream(f).pipe(res);
      });
    },
    writeBundle(opts) {
      const out = opts.dir || path.join(here, "dist");
      for (const d of DATA_DIRS) fs.cpSync(path.join(repo, d), path.join(out, d), {recursive: true, filter: s => !teacherFile(s) && !s.endsWith(".DS_Store")});
    },
  };
}

/** cli/src/engine-modules.js finds the engine with a computed dynamic import and a top-level await, which a bundler cannot follow.
 *  Here the engine is always the sibling directory, so give the bundle the same modules as static imports (cli/ stays untouched). */
function cliEngineModules() {
  const file = path.join(repo, "cli/src/engine-modules.js");
  return {
    name: "opr-cli-engine-modules", enforce: "pre",
    load(id) {
      if (path.resolve(id.split("?")[0]) !== file) return null;
      const modules = {addr: "addr", addr6: "addr6", spec: "spec", yaml: "yaml", models: "models",
        management: "management", dhcp: "dhcp", logbus: "logbus", clock: "clock", cdp: "cdp",
        pdu: "pdu", acl: "acl", files: "files", tftp: "tftp", apps: "apps", ftp: "ftp", mail: "mail", deviceClock: "device-clock", poe: "poe", dtp: "dtp", aaaConfig: "aaa-config", duplex: "duplex", socketsMod: "sockets", gre: "gre", ipsec: "ipsec", cable: "cable", hostwall: "hostwall", netmgmt: "netmgmt", snmp: "snmp", pcap: "pcap", dnsrecords: "dnsrecords",
        speed: "speedtest",
        radio: "radio", things: "things", igmp: "igmp", vtp: "vtp", qos: "qos"};
      return Object.entries(modules).map(([name, source]) =>
        `export * as ${name} from ${JSON.stringify(path.join(repo, "engine/src", source + ".js"))};`).join("\n");
    },
  };
}

export default defineConfig({
  base: "./",
  resolve: {alias: [{find: "./wireless-crypto.js", replacement: path.join(here, "src/wireless-crypto.js")}]},
  worker: {plugins: () => [cliEngineModules()]},
  plugins: [cliEngineModules(), react(), labData()],
  server: {fs: {allow: [repo]}},
  build: {outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 800},
});
