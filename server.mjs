import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import chatHandler from "./netlify/functions/bakus-ai-chat.mjs";
import healthHandler from "./netlify/functions/bakus-ai-health.mjs";

const root = process.cwd();
const port = Number(process.env.PORT || 10000);
const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

function sendWebResponse(res, response) {
  res.statusCode = response.status;
  response.headers.forEach((value, key) => res.setHeader(key, value));
  if (!response.body) return res.end();
  Readable.fromWeb(response.body).pipe(res);
}

async function toWebRequest(req, body) {
  const protocol = req.headers["x-forwarded-proto"] || "https";
  const host = req.headers.host || "localhost";
  const init = { method: req.method, headers: req.headers };
  if (body && !["GET", "HEAD"].includes(req.method || "GET")) init.body = body;
  return new Request(`${protocol}://${host}${req.url || "/"}`, init);
}

async function serveStatic(req, res) {
  if (!["GET", "HEAD"].includes(req.method || "GET")) {
    res.writeHead(405, { "content-type": "text/plain; charset=utf-8", allow: "GET, HEAD" });
    return res.end("Method Not Allowed");
  }
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url || "/", "http://localhost").pathname); }
  catch { res.writeHead(400); return res.end("Bad Request"); }
  if (pathname === "/") pathname = "/index.html";
  const filePath = resolve(root, `.${pathname}`);
  if (filePath !== root && !filePath.startsWith(root + sep)) {
    res.writeHead(403); return res.end("Forbidden");
  }
  try {
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error("Not a file");
    const content = await readFile(filePath);
    res.writeHead(200, {
      "content-type": mimeTypes[extname(filePath).toLowerCase()] || "application/octet-stream",
      "content-length": content.length,
      "cache-control": pathname === "/index.html" ? "no-cache" : "public, max-age=3600",
      "x-content-type-options": "nosniff",
    });
    return req.method === "HEAD" ? res.end() : res.end(content);
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    return res.end("Not Found");
  }
}

const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url || "/", "http://localhost").pathname;
    if (pathname === "/health" && req.method === "GET") {
      return sendWebResponse(res, await healthHandler());
    }
    if (pathname === "/chat" && req.method === "POST") {
      const chunks = [];
      let total = 0;
      for await (const chunk of req) {
        total += chunk.length;
        if (total > 32 * 1024 * 1024) {
          res.writeHead(413, { "content-type": "application/json; charset=utf-8" });
          return res.end(JSON.stringify({ detail: "La requête dépasse la limite de 32 Mo." }));
        }
        chunks.push(chunk);
      }
      const webRequest = await toWebRequest(req, Buffer.concat(chunks));
      return sendWebResponse(res, await chatHandler(webRequest));
    }
    return await serveStatic(req, res);
  } catch (error) {
    console.error("Bakus Academy request error:", error);
    if (!res.headersSent) res.writeHead(500, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ detail: "Erreur interne du serveur Bakus Academy." }));
  }
});

server.listen(port, "0.0.0.0", () => {
  console.log(`Bakus Academy listening on port ${port}`);
});
