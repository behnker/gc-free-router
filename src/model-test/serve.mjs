// Serves one folder on 127.0.0.1 for headless Chrome, with a strict same-origin
// policy. Nothing outside the folder is served, links included.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".wasm": "application/wasm", ".svg": "image/svg+xml",
  ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8",
};

// City Hall's policy. 'wasm-unsafe-eval' lets the page compile its own WebAssembly
// module from the same origin; it allows no eval of strings.
export const STRICT_CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'";

export function serveFolder(dir, { csp = STRICT_CSP } = {}) {
  const root = fs.realpathSync(dir);
  const server = http.createServer((req, res) => {
    let file;
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      file = path.resolve(root, `.${decodeURIComponent(url.pathname)}`);
      if (url.pathname.endsWith("/")) file = path.join(file, "index.html");
      file = fs.realpathSync(file);
    } catch {
      file = null;
    }
    if (!file || (file !== root && !file.startsWith(`${root}${path.sep}`)) || !fs.statSync(file).isFile() || req.method !== "GET") {
      res.writeHead(404, { "content-type": "text/plain", "content-security-policy": csp });
      res.end("not found");
      return;
    }
    res.writeHead(200, {
      "content-type": TYPES[path.extname(file).toLowerCase()] || "application/octet-stream",
      "content-security-policy": csp, "x-content-type-options": "nosniff", "cache-control": "no-store",
    });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const origin = `http://127.0.0.1:${server.address().port}`;
      resolve({ origin, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) });
    });
  });
}
