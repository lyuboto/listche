// Tiny static server for public/. Listens on all interfaces so a phone on the same Wi-Fi can open it.
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ROOT } from "./lib.js";

const PUBLIC = path.join(ROOT, "public");
const PORT = Number(process.env.PORT || 5173);
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".jpg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json" };

http
  .createServer((req, res) => {
    const url = decodeURIComponent(new URL(req.url, "http://x").pathname);
    let file = path.normalize(path.join(PUBLIC, url));
    if (!file.startsWith(PUBLIC)) return res.writeHead(403).end();
    if (url.endsWith("/")) file = path.join(file, "index.html");
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) return res.writeHead(404).end("Not found");
      const ext = path.extname(file);
      res.writeHead(200, {
        "Content-Type": TYPES[ext] || "application/octet-stream",
        "Cache-Control": ext === ".jpg" || ext === ".webp" ? "public, max-age=604800" : "no-cache",
      });
      fs.createReadStream(file).pipe(res);
    });
  })
  .listen(PORT, "0.0.0.0", () => {
    const lan = Object.values(os.networkInterfaces()).flat().find((i) => i?.family === "IPv4" && !i.internal)?.address;
    console.log(`Brochures app: http://localhost:${PORT}${lan ? `  ·  on your phone: http://${lan}:${PORT}` : ""}`);
  });
