import fs from "node:fs/promises";
import path from "node:path";
import {assetPath, inside} from "./paths.mjs";

export const csp = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-src 'none'; frame-ancestors 'none'; form-action 'none'";
const types = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".md": "text/markdown", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".ico": "image/x-icon", ".yaml": "text/yaml", ".woff2": "font/woff2",
};

export function installProtocol(protocol, roots) {
  protocol.handle("app", async request => {
    const url = new URL(request.url);
    const headers = {"Content-Security-Policy": csp, "X-Content-Type-Options": "nosniff"};
    const missing = () => new Response("Not found", {status: 404, headers});
    if (request.method !== "GET" || url.port || url.username || url.password || !Object.hasOwn(roots, url.hostname)) return missing();

    let root = roots[url.hostname];
    let pathname = url.pathname;
    if (url.hostname === "docs") {
      if (pathname.startsWith("/markdown/")) {
        root = roots.markdown;
        pathname = pathname.slice("/markdown".length);
        if (!/\.md$/i.test(pathname)) return missing();
      } else if (pathname.startsWith("/img/studio/") && /\.png$/i.test(pathname)) {
        root = path.join(roots.markdown, "img", "studio");
        pathname = pathname.slice("/img/studio".length);
      } else if (pathname === "/guide-renderer.js") {
        root = roots.studio;
      } else if (!["/", "/guide.js", "/auxiliary.css"].includes(pathname)) return missing();
    } else if (url.hostname === "terminal") {
      if (pathname.startsWith("/vendor/")) {
        root = roots.vendor;
        pathname = pathname.slice("/vendor".length);
      } else if (!["/", "/terminal.js", "/auxiliary.css"].includes(pathname)) return missing();
    } else if (url.hostname !== "studio") return missing();

    const file = assetPath(root, pathname === "/" && url.hostname !== "studio" ? "/" + url.hostname.replace("docs", "guide") + ".html" : pathname);
    if (!file) return missing();
    try {
      const [realRoot, realFile] = await Promise.all([fs.realpath(root), fs.realpath(file)]);
      if (!inside(realRoot, realFile) || !(await fs.stat(realFile)).isFile()) return missing();
      headers["Content-Type"] = types[path.extname(realFile)] || "application/octet-stream";
      return new Response(await fs.readFile(realFile), {headers});
    } catch { return missing(); }
  });
}
