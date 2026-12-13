import type { Egide } from "@egide-js/express";
import express, { type Express } from "express";

// createEgide({ ..., allowUnguarded: ["GET /health", "/docs/*"] })
export function declareUnguarded(app: Express, egide: Egide<{ id: string }>): void {
  app.get("/health", (_req, res) => {
    res.send("ok");
  });
  app.use("/docs", express.static("docs"));
  // Not in allowUnguarded: the function itself is marked.
  app.use(egide.unguarded(express.static("public")));
}
