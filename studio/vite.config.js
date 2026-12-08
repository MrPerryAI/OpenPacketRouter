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
const TYPES = {".json": "application/json", ".md": "text/markdown; charset=utf-8"};

function labData() {
  return {
    name: "opr-lab-data",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const p = decodeURIComponent((req.url || "").split("?")[0]).replace(/^\/+/, "");
        if (!DATA_DIRS.some(d => p.startsWith(d + "/"))) return next();
        const f = path.join(repo, p);
        if (!f.startsWith(repo) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.statusCode = 404; return res.end(); }
        res.setHeader("content-type", TYPES[path.extname(f)] || "application/octet-stream");
        fs.createReadStream(f).pipe(res);
      });
    },
    writeBundle(opts) {
      const out = opts.dir || path.join(here, "dist");
      for (const d of DATA_DIRS) fs.cpSync(path.join(repo, d), path.join(out, d), {recursive: true, filter: s => !s.endsWith(".DS_Store")});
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
      const mods = ["addr", "addr6", "spec", "yaml", "models", "management", "dhcp", "logbus", "clock", "cdp", "pdu", "acl", "files", "tftp", "apps"].map(m => path.join(repo, "engine/src", m + ".js"));
      return mods.map((f, i) => `import * as m${i} from ${JSON.stringify(f)};`).join("\n") + "\nexport const [addr, addr6, spec, yaml, models, management, dhcp, logbus, clock, cdp, pdu, acl, files, tftp, apps] = [m0, m1, m2, m3, m4, m5, m6, m7, m8, m9, m10, m11, m12, m13];\n";
    },
  };
}

export default defineConfig({
  base: "./",
  resolve: {alias: [{find: "./wireless-crypto.js", replacement: path.join(here, "src/wireless-crypto.js")}]},
  plugins: [cliEngineModules(), react(), labData()],
  server: {fs: {allow: [repo]}},
  build: {outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 800},
});
