# Internals

Notes for contributors on choices that depend on third-party behavior. Each section records the versions it was checked against; update it when those change.

## Tooling

Checked on 2026-12-11 with Node 26.14.0 and pnpm 12.25.1.

| Tool | Version | Works with TypeScript 7? | Setup |
| --- | --- | --- | --- |
| `tsc -b` (build, typecheck) | typescript 7.0.2 | Yes | Native compiler, installed as `typescript-native` |
| typescript-eslint (typed lint) | 8.75.0 | No | Uses the TypeScript 6 API from `@typescript/typescript6` |
| `vitest --typecheck` | vitest 5.1.2 | Yes | Spawns the `tsc` binary (TypeScript 7) |
| `@arethetypeswrong/cli` | 0.18.5 | Yes | Bundles its own TypeScript (5.6.1-rc) |
| publint | 0.3.25 | Not applicable | Does not use TypeScript |

### TypeScript 6 API for typescript-eslint

TypeScript 7 no longer ships the JavaScript compiler API that tools load with `require("typescript")`: the package `main` only exposes a version string and the new API lives under `typescript/unstable/*`. typescript-eslint 8.75.0 declares `typescript >=4.8.4 <6.1.0` as a peer and throws `typescript-eslint does not support TS 7.0` when it loads TypeScript 7 (tracked in typescript-eslint issue #10940).

The root `package.json` therefore installs both compilers under different names:

```json
"typescript": "npm:@typescript/typescript6@^6.0.2",
"typescript-native": "npm:typescript@^7.0.2"
```

- Code that imports `typescript` (typescript-eslint, vitest's install check) gets the TypeScript 6 API. `@typescript/typescript6` names its binary `tsc6`, so it does not clash.
- Every `tsc` call (build, typecheck, vitest typecheck, scripts) runs TypeScript 7.
- pnpm `overrides` do not apply to peer dependencies (tested), so aliasing the root `typescript` entry is the only way to give typescript-eslint the TypeScript 6 API without a separate workspace package.
- Typed lint rules see the program through TypeScript 6. Both versions share the same type checker semantics, but a type error reported only by one of them is possible.
- Editors that use the workspace `node_modules/typescript` get the TypeScript 6 language service. Use the TypeScript native preview extension for the TypeScript 7 one.

Remove the alias once typescript-eslint supports TypeScript 7.

### vitest typecheck

Vitest runs `tsc --noEmit --pretty false -p tsconfig.typecheck.json` and parses the output. A deliberately wrong `expectTypeOf` assertion fails the `types` project as expected with TypeScript 7. Vitest still labels type testing as experimental.

### arethetypeswrong

attw analyzes the packed tarball with its bundled TypeScript 5.6.1-rc, independently of the project compiler. It reads the declarations emitted by TypeScript 7 without issue today; it would break if TypeScript 7 emitted declaration syntax that 5.6 does not parse. CI runs it with `--profile esm-only`, which ignores the `node10` and CommonJS rows.

### Other notes

- pnpm 12 reads only registry and auth settings from `.npmrc`. Settings such as `engineStrict` live in `pnpm-workspace.yaml`.
- `tsc -b` writes `tsconfig.tsbuildinfo` next to each package `tsconfig.json`, outside `dist`, so it is not published. Deleting `dist` by hand leaves the build "up to date": run `pnpm clean` instead.
- Declaration maps point to `src/`, which is not published (`files` is `["dist"]`), so "go to definition" in a consumer project lands on the `.d.ts` file.

## Express 5 router internals

The F09 startup scan walks the Express router stack. These structures are private to the `router` package, so `packages/express/test/router-internals.test.ts` pins every assumption below and the nightly `compat` workflow runs it against the latest express, router and zod.

Checked on 2026-12-11 against:

- express 5.3.0 with router 2.3.0 (installed version);
- express 5.3.0 with router 2.2.0, the lowest router allowed by express 5.3.0 (`^2.2.0`);
- express 5.0.0 with router 2.0.0.

The canary test passes on all three, and the nightly `compat` workflow keeps running these combinations on Node 24 and 26 so the router < 2.3 branches stay covered.

### Stack shape

| Assumption | Result |
| --- | --- |
| `app.router` is created lazily, returns the same instance, and its `stack` starts empty (Express 5 adds no built-in layers) | Confirmed |
| `app._router` exists | Refuted: absent at runtime, although `@types/express` still declares it |
| Each `app.get/post/...(path, ...handlers)` and `app.route(path)` pushes one layer with `layer.route` | Confirmed |
| `layer.route.path` is the path as given (string, array or RegExp) | Confirmed |
| `layer.route.stack[]` has one entry per handler with a lowercase `.method` and the function in `.handle` | Confirmed. Route-level middleware looks exactly like a handler |
| `app.all(path, fn)` marks the route with `methods._all` | Refuted: Express expands it into one entry per method of `http.METHODS` (including `query` on Node 26). Only `router.all()` and `route.all()` use `method: undefined` and `methods._all` |
| A nested router is `layer.handle`, with its own `stack`, and `layer.route` is undefined | Confirmed. `layer.name` is `"router"` |
| `layer.regexp` exists | Refuted in all 2.x versions. `layer.keys` exists only up to 2.2 |
| `express.static()` can be recognized by name | Confirmed: `layer.name === "serveStatic"` |
| `path-to-regexp` can be imported | Refuted: it is a dependency of `router`, not of our packages, and pnpm does not expose it. 0.1 ships its own small parser for `:param` segments |

### Mount paths

Hypothesis tested: router 2 does not keep the mount path of `app.use("/x", router)` on the layer.

- router 2.0.0 to 2.2.x: holds. The path only lives inside the matcher closures; nothing on the layer holds `"/x"` until a match has run.
- router 2.3.0: does not hold. The layer keeps it as `layer.rawPath`, and the new public `Router#listRoutes()` returns `{ path, methods, router }` for routes and mounted routers (not for plain middleware or sub-apps).

express 5.3.0 accepts router `^2.2.0`, and router is not a peer of `@egide-js/express`, so the scan cannot require 2.3. It must not depend on `rawPath` or `listRoutes()`: build route patterns for guarded routes from the `prefix` given to `egide.guard()`, and match `allowUnguarded` entries with `layer.match(samplePath)`. `rawPath` can improve error messages when present.

### Matching sample paths

`allowUnguarded` entries are checked by calling `layer.match(samplePath)` on the layers found by the scan. Pinned behavior:

| Assumption | Result |
| --- | --- |
| A route layer is anchored at the end: `/health` matches `/health` and `/health/`, not `/health/x` nor `/healthz` | Confirmed |
| A parameter segment matches a sample path: `/accounts/:id` matches `/accounts/42`, not `/accounts` nor `/accounts/42/history` | Confirmed |
| `layer.match()` knows the HTTP method | Refuted: it only takes a path. The method has to be read from `route.methods` (or `route.stack[].method`) |
| A `use()` layer matches by prefix, on segment boundaries | Confirmed: `/api` matches `/api/accounts/1`; a sub-app mounted at `/admin` matches `/admin` and `/admin/x`, not `/administrator` |
| The matched prefix is exposed | Up to 2.2: `match()` returns `true` and stores it as a side effect in `layer.path` (with `layer.params` and `layer.keys`) on the shared layer. From 2.3: `match()` returns `{ params, path, keys, pattern }` or `false`, and the layer has no `path` property |
| `layer.keys` exists | Up to 2.2 only, set at construction |

The scan must only test the result of `match()` for truthiness, and must not read `layer.path` or `layer.keys`.

### Sub-apps

`app.use("/admin", subApp)` pushes a layer whose handle is an anonymous closure named `mounted_app`. The sub-app's router is not reachable from the parent stack. Only the child knows the link (`subApp.mountpath`, `subApp.parent`). The scan therefore cannot recurse into sub-apps.

### 0.1 design decision for unguarded code

Taken from the facts above, so the scan never depends on `rawPath`, `listRoutes()` or the side effects of `match()`:

- A sub-app (`mounted_app` layer) makes the scan fail closed, unless its mount prefix is listed in `allowUnguarded` as a prefix pattern, for example `"/admin/*"`. The scan checks the entry by calling `layer.match("/admin/x")` with a sample path built from the pattern. Everything inside an allowed sub-app is then outside Egide, which the documentation must state.
- Routes of a router that was not created by `egide.guard()` are allowed only when an `allowUnguarded` entry covers them:
  - an exact pattern for a route registered directly on the app (`"GET /health"`), matched with `layer.match()` on a sample path and with the method read from `route.methods`;
  - a mount prefix (`"/static/*"`) for a router or middleware mounted with `app.use()`, matched on the `use()` layer itself.
- Exact patterns are not resolved inside unguarded nested routers: their full path would need the mount path, which router < 2.3 does not expose.

### Automatic OPTIONS and HEAD

| Case | Result |
| --- | --- |
| OPTIONS on a route, nothing else answers | 200, `Allow: GET, HEAD`, body `GET, HEAD` |
| OPTIONS on a route registered on the app, with a terminal catch-all 404 middleware last | 404 from the catch-all: the automatic responder does not fire (hypothesis confirmed) |
| OPTIONS on a route inside a router mounted with `app.use("/api", router)`, catch-all last on the app | 200 with `Allow`: the nested router answers when it runs out of layers, before control returns to the parent catch-all |
| HEAD on a GET route | The GET handler runs; same status and `Content-Length`, no body |
| HEAD on an unknown path | Catch-all 404 headers, no body |

A catch-all on the app therefore does not stop OPTIONS from revealing which paths exist under a guard prefix. Each guard router starts with a middleware that answers OPTIONS with the canonical 404. Every other unmatched request leaves the router, so guards with overlapping prefixes work, and reaches the catch-all that `install()` adds.

### Malformed parameters

The router decodes parameters while it matches. `GET /accounts/%E0` raises a `URIError` with `status` 400, but only when the path has the shape of an existing route. The error handler answers it with the canonical 404.

## Request bodies

Checked on 2026-12-12 with Node 26.14.0, express 5.3.0 (body-parser 2.4.0) and express 5.0.0. `packages/express/test/body.test.ts` covers each point.

- `express.json()` reads the rest of an oversized body before it reports the error, so an endless chunked upload would never get an answer. The adapter counts the bytes itself and answers as soon as `bodyLimit` is passed.
- `express.json()` never calls back when the client leaves in the middle of a compressed body. The adapter listens for `close` on the request.
- `express.json()` turns an empty body into `{}`. Its `verify` hook sees the decoded bytes, which tells the two apart.
- After a response on a kept-alive connection, Node reads and drops the rest of the body, whatever its size. With `Connection: close` it destroys the socket once the response is flushed, so the adapter sends that header whenever a body is left unread. The exception is the 404, whose headers must not depend on the route: an upload to an unknown path is read until the client stops or `server.requestTimeout` expires, as in any Express app.
- Node answers `Expect: 100-continue` with 100 Continue before the app runs, unless the server has a `checkContinue` listener. A client that waits for it is told to send its body even when the answer is then a 401.
- Node adds `Content-Length: 0` to an empty GET response but not to its HEAD counterpart, so the adapter sets it.
