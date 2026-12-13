# @egide-js/express

Express 5 adapter for [Egide](https://github.com/valencesama47/Egide).

Pre-release: the API may still change before 0.1.

Requires Node.js 24 or later, with `express` 5, `zod` 4.5 or a later 4.x, and `@egide-js/core` as peer dependencies. TypeScript projects also need `@types/express` 5. Without it and with `skipLibCheck: true`, the compiler reports nothing in these declarations, and `req` in `identify` and `app` in `install` silently become `any`.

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

[Getting started](https://github.com/valencesama47/Egide/tree/main/docs/getting-started.md) builds a similar API step by step. See also [every option and response](https://github.com/valencesama47/Egide/tree/main/docs/configuration.md), [observe mode](https://github.com/valencesama47/Egide/tree/main/docs/observe-mode.md) and the [known limits](https://github.com/valencesama47/Egide/tree/main/docs/limits.md).

## Routes outside Egide

`install(app)` throws when the app holds a route that does not go through a guard, and lists all of them. The app is left unchanged, so `install()` can be called again once it is fixed. The `no-unguarded-route` rule of [`@egide-js/eslint-plugin`](https://github.com/valencesama47/Egide/tree/main/packages/eslint-plugin) reports most of them in the editor.

To allow something on purpose, list it in `allowUnguarded` or mark the function with `egide.unguarded()`:

```ts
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
```

| Code outside guards | What it needs |
| --- | --- |
| Middleware without a path, such as `cors()` or `helmet()` | Nothing |
| Error handler | Nothing |
| Middleware with a path | An entry or a mark. In front of guarded routes, a mark: `app.use("/accounts", egide.unguarded(cors()))` |
| Route | An entry, or a mark on every handler |
| Static files, even without a path | An entry for their path, or a mark |
| Router | An entry for its path or a mark, which allow everything in it. Otherwise its content is checked by the same rules, but entries do not apply there |
| Sub-app | Mount it under a path and list that path. It cannot be marked |
| `param()` callback | A mark, since it can answer a request before a guard does |

### `allowUnguarded`

Entries cover what is declared on the app itself, not inside a router.

- `"GET /health"` allows the route with exactly this method and path, as written in `app.get("/health", ...)`. `/:page` or `/Health` is another route.
- GET includes the HEAD requests that Express answers with it. A handler added with `app.head()` needs its own entry.
- List each method of `app.route()`. For `app.all()`, use `egide.unguarded()`.
- `"/docs/*"` allows everything mounted with `app.use("/docs", ...)`, and all of it is outside Egide. These entries need `router` 2.3 or later, a dependency of `express` (see `npm ls router`). With an older one, `install()` asks you to update it; the other entries and the marks work.
- Only plain paths can be listed, with `:name` segments for a route. For a wildcard, a list of paths or a RegExp, use `egide.unguarded()`.
- An entry that matches nothing on the app is refused.
- An entry that hides a guarded route is refused, such as `"/accounts/*"` when a guard serves `/accounts/:id`. `"GET /accounts/me"` is accepted and is answered outside Egide.

### `egide.unguarded(handler)`

Allows one function, wherever it is mounted, and returns it. You vouch for it: if it answers requests meant for a guarded route, Egide does not run.

- A package that gives a list of handlers, such as `swaggerUi.serve`, needs a mark on each of them.
- A marked router is allowed with everything in it, now and later.
- Mark the final function: `bind()` or a wrapper of your own gives another one, without the mark.
- Monitoring tools that replace handlers are fine when they keep the original in `__original`, as OpenTelemetry does. With the others, list the path. `param()` callbacks have no path to list, so they cannot be used with such a tool.

### After `install()`

The check runs again on the first request, to catch what was added in between, such as a route on a router that was already mounted. If it finds something, that request and all later ones get a 500 with an `egide.unguarded_route` event, until the code is fixed and the process restarted.

### What the check cannot see

- What a function does. Middleware without a path that answers requests by itself, after reading `req.path` for example, looks like `cors()`. Some GraphQL servers and admin panels work this way, and so does a router or a sub-app wrapped in a function.
- What runs before or beside the app: a function given to `http.createServer()` that answers without calling the app, WebSocket upgrades, a parent app that this one is mounted in.
- What is added after the first request.
- What is added after `install()`, when requests reach the app through a reference to `app.handle` taken before `install()`, or through `app.router.handle()`: these skip the check on the first request.
- Some body parsers in front of guarded routes: those that do not come from Express, wrapped ones, and those that only run for some values of a path parameter. A guarded request whose body they parsed gets a 500.

## Things to know

- `install(app)` comes last. It also adds the 404 and error handlers, so middleware added to the app afterwards is never reached, and a route added afterwards blocks every request.
- Do not mount `express.json()` or another body parser in front of guarded routes. Egide parses JSON itself, after the caller is identified. `install()` refuses `express.json()`, `urlencoded()`, `raw()` and `text()` when they can run before a guarded route, marked or not. A parser on the routes that need it, such as a webhook, is fine.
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
