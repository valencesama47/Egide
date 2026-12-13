import { randomUUID } from "node:crypto";
import { MemoryStore, notFound, reply } from "@egide-js/core";
import { createEgide } from "@egide-js/express";
import express from "express";
import { z } from "zod";

interface User {
  id: string;
}

// Stand-ins for your own sessions and database.
const users = new Map<string, User>([
  ["alice-token", { id: "alice" }],
  ["bob-token", { id: "bob" }],
]);
const notes = new Map([["1", { owner: "alice", text: "Buy milk" }]]);

const egide = createEgide<User>({
  mode: "enforce",
  store: new MemoryStore(),
  hashKey: process.env.EGIDE_HASH_KEY ?? "",
  trustProxy: false,
  ipLimit: { max: 300, per: "1m" },
  identify: (req) => users.get(req.get("authorization")?.replace("Bearer ", "") ?? "") ?? null,
  allowUnguarded: ["GET /health"],
});

const guard = egide.guard({ prefix: "/notes" });

guard.get(
  "/:id",
  {
    input: { params: z.strictObject({ id: z.string() }) },
    who: ({ user, input }) => notes.get(input.params.id)?.owner === user.id,
  },
  ({ input }) => notes.get(input.params.id) ?? notFound(),
);

guard.post(
  "/",
  {
    input: { body: z.strictObject({ text: z.string().max(500) }) },
    who: () => true, // any identified user
    limit: { max: 5, per: "1m" },
  },
  ({ user, input }) => {
    const id = randomUUID();
    notes.set(id, { owner: user.id, text: input.body.text });
    return reply({ status: 201, body: { id } });
  },
);

const app = express();
app.get("/health", (_req, res) => {
  res.send("ok");
});
egide.install(app); // last, after every route and middleware
app.listen(Number(process.env.PORT ?? "3000"));
