import { MemoryStore, notFound, reply } from "@egide-js/core";
import { createEgide } from "@egide-js/express";
import express from "express";
import { z } from "zod";

interface User {
  id: string;
}

const accounts = new Map([["a1", { owner: "alice", label: "Savings" }]]);

const egide = createEgide<User>({
  mode: "enforce",
  store: new MemoryStore(),
  hashKey: process.env.EGIDE_HASH_KEY ?? "", // openssl rand -hex 32
  trustProxy: false,
  ipLimit: { max: 300, per: "1m" },
  // Replace with your own authentication. Return null for an anonymous caller.
  identify: (req) => (req.get("authorization") === "Bearer demo" ? { id: "alice" } : null),
});

const guard = egide.guard({ prefix: "/accounts" });

guard.get(
  "/:id",
  {
    input: { params: z.strictObject({ id: z.string() }) },
    who: ({ user, input }) => accounts.get(input.params.id)?.owner === user.id,
    limit: { max: 60, per: "1m" },
  },
  ({ input }) => accounts.get(input.params.id) ?? notFound(),
);

guard.post(
  "/",
  {
    input: { body: z.strictObject({ label: z.string().max(80) }) },
    who: () => true, // any identified user
  },
  ({ user, input }) => {
    const id = crypto.randomUUID();
    accounts.set(id, { owner: user.id, label: input.body.label });
    return reply({ status: 201, headers: { Location: `/accounts/${id}` }, body: { id } });
  },
);

const app = express();
egide.install(app); // after every other route and middleware
app.listen(3000);
