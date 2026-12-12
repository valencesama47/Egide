# @egide-js/express

Express 5 adapter for [Egide](https://github.com/valencesama47/Egide).

Pre-release: the API may still change before 0.1. The startup check that refuses routes declared outside Egide is not there yet.

Requires Node.js 24 or later, with `express` 5, `zod` 4 and `@egide-js/core` as peer dependencies. TypeScript projects also need `@types/express` 5. Without it and with `skipLibCheck: true`, the compiler reports nothing in these declarations, and `req` in `identify` and `app` in `install` silently become `any`.

## Usage

```ts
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
  hashKey: process.env.EGIDE_HASH_KEY ?? "", // at least 32 bytes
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
```

## Things to know

- `install(app)` comes last. It also adds the 404 and error handlers, so nothing mounted on the app afterwards is reached.
- Do not mount `express.json()` or another body parser in front of guarded routes. Egide parses JSON itself, after the caller is identified; a request whose body is already parsed gets a 500.
- Paths accept static segments and `:name` segments only. Case and a trailing slash do not matter, and two routes that match the same requests are refused. The first declared route wins, so declare `/me` before `/:id`.
- The `case sensitive routing` and `strict routing` settings of the app do not apply inside guards.
- A request refused by `who` gets the same 404 as an unknown route, which hides whether the resource exists. It does not hide the route itself: a 400, 401 or 429 shows that the route is declared.
- OPTIONS gets the same 404 as an unknown route. Mount `cors()` before `install()` if browsers call the API from another origin.
- An error from your own middleware gives a 500 and an `app.error` event, even when it has a 4xx `status` (see below). The default log prints only the error name; pass a `log` function to get the error itself.
- Caching headers set by your own middleware, such as `Cache-Control: public`, are dropped from error responses but kept on successful ones. Do not set them in front of routes that return private data.
- One Egide instance per app: `install()` refuses an app where another instance is installed.

### Client errors of your own middleware

An error handler mounted before `install()` sees the errors of the middleware above it first, and can answer some of them itself:

```ts
import type { ErrorRequestHandler } from "express";

export const clientErrors: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  const status = error instanceof Error && "status" in error ? error.status : undefined;
  if (typeof status === "number" && status >= 400 && status < 500 && !res.headersSent) {
    res.status(status).json({ error: "bad_request" });
  } else {
    next(error);
  }
};
```

Mount it with `app.use(clientErrors)`, after your middleware and before `egide.install(app)`.

License: MIT
