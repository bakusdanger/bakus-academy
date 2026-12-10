import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import aiChat from "./netlify/functions/bakus-ai-chat.mjs";
import aiHealth from "./netlify/functions/bakus-ai-health.mjs";

const root = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 10000);
const mime = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".webmanifest": "application/manifest+json",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".webp": "image/webp", ".svg": "image/svg+xml", ".ico": "image/x-icon",
  ".woff": "font/woff", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8"
};

function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function serveStatic(req, res, pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return sendJson(res, 400, { error: "URL invalide" }); }
  if (decoded.includes("\\") || decoded.split("/").some(part => part.startsWith(".") && part !== ".")) {
    return sendJson(res, 404, { error: "Introuvable" });
  }
  let relative = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  if (relative.startsWith("netlify/") || ["package.json", "package-lock.json", "server.mjs", "netlify.toml"].includes(relative)) {
    return sendJson(res, 404, { error: "Introuvable" });
  }
  let target = path.resolve(root, relative);
  if (!target.startsWith(root + path.sep) && target !== path.join(root, "index.html")) return sendJson(res, 403, { error: "Interdit" });
  try {
    const info = await stat(target);
    if (info.isDirectory()) target = path.join(target, "index.html");
    const data = await readFile(target);
    const type = mime[path.extname(target).toLowerCase()] || "application/octet-stream";
    res.writeHead(200, {
      "content-type": type,
      "cache-control": path.basename(target) === "index.html" || path.basename(target) === "sw.js" ? "no-cache" : "public, max-age=3600"
    });
    if (req.method === "HEAD") return res.end();
    res.end(data);
  } catch {
    if (!path.extname(relative)) {
      try {
        const data = await readFile(path.join(root, "index.html"));
        res.writeHead(200, { "content-type": mime[".html"], "cache-control": "no-cache" });
        return res.end(data);
      } catch {}
    }
    sendJson(res, 404, { error: "Introuvable" });
  }
}

const allowedNetlifyOrigin = (origin) => {
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    return parsed.protocol === "https:" && parsed.hostname.endsWith(".netlify.app");
  } catch { return false; }
};

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  if (allowedNetlifyOrigin(origin)) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("vary", "Origin");
    res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
    res.setHeader("access-control-allow-headers", "Authorization, Content-Type");
    res.setHeader("access-control-max-age", "86400");
  }
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }
  const url = new URL(req.url || "/", "http://localhost");
  try {
    if (url.pathname === "/health" && req.method === "GET") {
      const response = await aiHealth(new Request("http://localhost/health"));
      res.writeHead(response.status, Object.fromEntries(response.headers));
      return res.end(await response.text());
    }
    if (url.pathname === "/chat" && req.method === "POST") {
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (Array.isArray(value)) headers.set(key, value.join(", "));
        else if (value !== undefined) headers.set(key, value);
      }
      const request = new Request("http://localhost/chat", { method: "POST", headers, body: req, duplex: "half" });
      const response = await aiChat(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (!response.body) return res.end();
      const reader = response.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!res.write(Buffer.from(value))) await new Promise(resolve => res.once("drain", resolve));
      }
      return res.end();
    }
    if (req.method === "GET" || req.method === "HEAD") return await serveStatic(req, res, url.pathname);
    sendJson(res, 405, { error: "Méthode non autorisée" });
  } catch (error) {
    if (!res.headersSent) sendJson(res, 500, { error: "Erreur interne du serveur" });
    else res.destroy(error);
  }
});

server.listen(port, "0.0.0.0", () => {
  console.log(`Bakus Academy listening on port ${port}`);
});
