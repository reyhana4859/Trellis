import "dotenv/config";
import express from "express";
import fs from "fs";
import path from "path";
import { createServer as createViteServer } from "vite";
import { createApiRouter } from "./app/api/routes.ts";
import { initializeCheckpointer } from "./app/graph/checkpointer.ts";
import { ensureAuditSchema } from "./app/audit.ts";
import { ensureEscalationSchema } from "./app/graph/escalations.ts";
import { loadConfig } from "./app/config.ts";
import { logger } from "./app/logger.ts";

async function startServer() {
  const app = express();
  const port = 3000;
  const isProd = process.env.NODE_ENV === "production";

  app.use(express.json({ limit: "1mb" }));

  // Load Phase 0 YAML + environment configuration at startup
  const cfg = loadConfig();
  await initializeCheckpointer();
  if (process.env.DATABASE_URL) {
    await ensureEscalationSchema();
    await ensureAuditSchema();
  }

  // Mount Phase 0-2 REST & SSE API routes (/health, /tasks, /api/*)
  app.use(createApiRouter());

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), "dist");
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get("*", (req, res, next) => {
        if (req.path.startsWith("/api/") || req.path === "/health") {
          return next();
        }
        res.sendFile(path.join(distPath, "index.html"));
      });
    }
  }

  app.listen(port, "0.0.0.0", () => {
    logger.info("server", `Trellis Agent Orchestration Server listening on port ${port}`, {
      mode: isProd ? "production" : "development",
      defaultProvider: cfg.defaultProvider,
      agents: Object.keys(cfg.agentsConfig.agents),
    });
  });
}

startServer().catch((err) => {
  logger.error("server", "Fatal startup failure", {
    error: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
