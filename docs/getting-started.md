# Getting started

You will build a small notes API where each user only reads their own notes. Allow about ten minutes.

You need Node.js 24 or later. It runs TypeScript files directly, so there is no build step here.

## 1. Install

```sh
mkdir notes-api && cd notes-api
npm init -y && npm pkg set type=module
npm install express@5 zod@4 @egide-js/core @egide-js/express
npm install --save-dev @types/express@5 @types/node
```

## 2. Write the server

Save this as `server.ts`:

```ts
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
    who: ({ user, input }) => notes.get(input.params.id)?.owner === user.id,
  },
  ({ input }) => notes.get(input.params.id) ?? notFound(),
);

guard.post(
  "/",
  {
    input: { body: z.strictObject({ text: z.string().max(500) }) },
    who: "identified",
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
```

Each route has three parts:

1. **`input`**: a Zod schema for the query and the body, and for the path when its parameters need more than a string, such as `z.uuid()`. A field that is not declared is refused. Without a schema, each path parameter, such as `id` in `/:id`, is a string.
2. **`who`**: who may call the route. The handler runs only when it returns exactly `true`. It is mandatory; write `"identified"` to let in any identified user, whatever the resource, or `"public"` to let everybody in.
3. **The handler**: it receives the validated `input` and the `user`, and returns the response.

## 3. Start it

```sh
export EGIDE_HASH_KEY=$(openssl rand -hex 32)
node server.ts
```

Egide hashes user ids and IP addresses with this key before it stores or logs them. Keep it secret, and keep the same one between restarts.

## 4. Try it

In another terminal:

```sh
# Alice reads her note: 200
curl -i -H "Authorization: Bearer alice-token" http://localhost:3000/notes/1

# Bob tries to: 404, like a note that does not exist
curl -i -H "Authorization: Bearer bob-token" http://localhost:3000/notes/1

# No token: 401
curl -i http://localhost:3000/notes/1

# A field that is not declared: 400
curl -i -H "Authorization: Bearer alice-token" -H "Content-Type: application/json" \
  -d '{"text": "Call Bob", "isAdmin": true}' http://localhost:3000/notes
```

The server prints one line of JSON for Bob's attempt (`access.denied`) and one for the undeclared field (`input.invalid`).

Now add a route without Egide, before `egide.install(app)`, and restart:

```ts ignore
app.get("/debug", (_req, res) => res.json([...notes]));
```

The server does not start, and the error names `GET /debug`.

## 5. See it in the editor

The ESLint plugin reports such a route while you type:

```sh
npm install --save-dev eslint @egide-js/eslint-plugin typescript-eslint
```

```js
// eslint.config.js
import egide from "@egide-js/eslint-plugin";
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig({
  files: ["**/*.ts"],
  extends: [tseslint.configs.base, egide.configs.recommended],
  rules: { "egide/no-unguarded-route": ["error", { allow: ["GET /health"] }] },
});
```

Run it with `npx eslint .`.

## In an existing app

- Move one group of routes at a time to a guard. `install()` refuses the others until you list them in `allowUnguarded` or mark them with `egide.unguarded()`, see [Routes outside Egide](../packages/express/README.md#routes-outside-egide).
- Replace a global `express.json()` with one on each route that still needs it. Egide parses JSON itself, and `install()` refuses a parser that runs before a guarded route.
- Remove your catch-all 404 handler. Mounted before `install()`, it would answer instead of the guarded routes, and Egide adds its own.
- Mount `cors()`, `helmet()` and other middleware before `install()`.
- Start with [`mode: "observe"`](observe-mode.md) to choose your rate limits.

## Next

- [Configuration](configuration.md): every option, rule, response and log event
- [Known limits](limits.md): read it before you go to production
- [Bank API](../examples/bank-api): a larger example, with tests that attack it
