// Server: API under /api and the built client from the same origin
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import app from "./app.js";
import { database } from "./lib/db.js";
import { logger } from "./lib/logger.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const staticDir = process.env.STATIC_DIR ?? path.resolve(here, "../../evpredict/dist/public");

if (existsSync(path.join(staticDir, "index.html"))) {
  app.use(express.static(staticDir, {
    index: false, maxAge: "1h",
    // hashed bundles never change; the service worker and manifest must be checked on each load
    setHeaders: (res, file) => {
      if (file.includes(`${path.sep}assets${path.sep}`)) res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      else if (file.endsWith("sw.js") || file.endsWith(".webmanifest")) res.setHeader("Cache-Control", "no-cache");
    },
  }));
  // SPA fallback to index.html
  app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(staticDir, "index.html")));
  logger.info({ staticDir }, "serving client");
}

const port = Number(process.env.PORT ?? 5000);
const db = await database();
const server = app.listen(port, "0.0.0.0", (err?: Error) => {
  // Express 5 passes a listen error here instead of throwing it
  if (err) {
    const busy = (err as NodeJS.ErrnoException).code === "EADDRINUSE";
    logger.error({ port, err: err.message }, busy ? "port is already in use: another server is running, stop it or set PORT" : "cannot listen");
    void db.close().finally(() => process.exit(1));
    return;
  }
  logger.info({ port }, "EVPredict server listening");
});

// Ctrl+C or a platform stop: close the database cleanly, otherwise embedded PGlite files can be left broken
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (stopping) process.exit(1);
    stopping = true;
    logger.info({ signal }, "stopping");
    server.close();
    db.close().catch(() => undefined).finally(() => process.exit(0));
  });
}
