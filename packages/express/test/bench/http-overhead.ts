// Compares guarded routes with the same routes in plain Express, over HTTP on one connection.
// Fails when the 95th percentile grows by more than the budget.
import { once } from "node:events";
import { Agent, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { MemoryStore } from "@egide-js/core";
import { createEgide } from "@egide-js/express";
import express, { type Express } from "express";
import { z } from "zod";

const BUDGET_MS = 5;
const WARM_UP = 2_000;
const SAMPLES = 10_000;

const account = { id: "1", owner: "alice", label: "Checking" };
const params = z.strictObject({ id: z.string() });
const body = z.strictObject({ label: z.string().max(80) });

function plainApp(): Express {
  const app = express();
  // Egide sends no ETag, so computing one here would hide part of its cost.
  app.disable("etag");
  app.get("/accounts/:id", (_req, res) => {
    res.json(account);
  });
  app.post("/accounts/:id", express.json(), (req, res) => {
    res.json(req.body);
  });
  return app;
}

function guardedApp(): Express {
  const egide = createEgide({
    mode: "enforce",
    store: new MemoryStore(),
    hashKey: "benchmark key, 32 bytes or longer",
    trustProxy: false,
    ipLimit: { max: 1_000_000, per: "1h" },
    identify: () => ({ id: "alice" }),
  });
  const limit = { max: 1_000_000, per: "1h" } as const;
  const guard = egide.guard({ prefix: "/accounts" });
  guard.get("/:id", { input: { params }, who: () => true, limit }, () => account);
  guard.post("/:id", { input: { params, body }, who: () => true, limit }, ({ input }) => input.body);
  const app = express();
  egide.install(app);
  return app;
}

interface Target {
  readonly server: Server;
  readonly agent: Agent;
  readonly port: number;
}

async function start(app: Express): Promise<Target> {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, agent: new Agent({ keepAlive: true, maxSockets: 1 }), port: (server.address() as AddressInfo).port };
}

function send({ agent, port }: Target, method: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const payload = method === "POST" ? JSON.stringify({ label: "Savings" }) : undefined;
    const headers = payload === undefined ? {} : { "Content-Type": "application/json", "Content-Length": payload.length };
    const startedAt = performance.now();
    request({ agent, port, host: "127.0.0.1", path: "/accounts/1", method, headers }, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error(`${method} answered ${String(res.statusCode)}`));
      }
      res.resume().on("end", () => {
        resolve(performance.now() - startedAt);
      });
    })
      .on("error", reject)
      .end(payload);
  });
}

function percentile(durations: readonly number[], rank: number): number {
  return durations.toSorted((a, b) => a - b)[Math.floor(durations.length * rank)] ?? Number.NaN;
}

const plain = await start(plainApp());
const guarded = await start(guardedApp());

for (const method of ["GET", "POST"]) {
  const durations = { plain: [] as number[], guarded: [] as number[] };
  // Alternated, so that a slow moment of the machine touches both.
  for (let i = 0; i < WARM_UP + SAMPLES; i++) {
    const pair = { plain: await send(plain, method), guarded: await send(guarded, method) };
    if (i >= WARM_UP) {
      durations.plain.push(pair.plain);
      durations.guarded.push(pair.guarded);
    }
  }
  for (const rank of [0.5, 0.95]) {
    const [before, after] = [percentile(durations.plain, rank), percentile(durations.guarded, rank)];
    const overhead = after - before;
    process.stdout.write(
      `${method} p${String(rank * 100)}: ${before.toFixed(3)} ms in Express, ${after.toFixed(3)} ms with Egide, +${overhead.toFixed(3)} ms\n`,
    );
    if (rank === 0.95 && !(overhead < BUDGET_MS)) {
      process.stderr.write(`over the budget of ${String(BUDGET_MS)} ms\n`);
      process.exitCode = 1;
    }
  }
}

for (const { server, agent } of [plain, guarded]) {
  agent.destroy();
  server.close();
}
