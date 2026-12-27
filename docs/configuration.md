# Configuration

## `createEgide(options)`

An invalid value or an unknown option throws at startup.

| Option | Required | Default | Meaning |
| --- | --- | --- | --- |
| `mode` | Yes | | `"enforce"`, or `"observe"` to log what the rate limits would block without blocking. See [Observe mode](observe-mode.md) |
| `store` | Yes | | Where counters and scores are kept: `new MemoryStore()`, or a store of your own, see [Writing a store](#writing-a-store) |
| `hashKey` | Yes | | Secret used to hash user ids and IP addresses. Generate it with `openssl rand -hex 32`. A key shorter than 32 bytes, with fewer than 10 distinct characters, or containing one of the placeholder words `change`, `example`, `placeholder`, `replace`, `secret` or `default` is refused |
| `trustProxy` | Yes | | How to find the client IP, see below |
| `identify` | Yes | | Receives the Express request and returns the user, `{ id: string, ... }`, or `null` for an anonymous caller. May be async. It runs before the body is read |
| `ipLimit` | No | None | `{ max, per }`: requests per IP address, all guarded routes together |
| `allowUnguarded` | No | `[]` | Routes allowed outside Egide, see [Routes outside Egide](../packages/express/README.md#routes-outside-egide) |
| `bodyLimit` | No | `102400` | Largest request body, in bytes |
| `storeTimeoutMs` | No | `50` | Time that one request may spend waiting for the store, in milliseconds |
| `retentionDays` | No | `30` | Longest time a score is kept. `MemoryStore` drops it earlier, once it has decayed to almost nothing |
| `log` | No | JSON on stdout | Receives every event, see [Log events](#log-events) |
| `mapError` | No | None | Turns an error thrown by a handler into a response, see [Errors from your own code](#errors-from-your-own-code) |

Durations are written `"30s"`, `"1m"` or `"2h"`.

### `trustProxy`

| Your setup | Value |
| --- | --- |
| Clients connect to Node.js directly | `false` |
| One reverse proxy in front, or `n` in a row | `1`, or `n` |
| Proxies with known addresses | `["10.0.0.0/8"]` |

With a number, two things must be true, otherwise a client can choose its own IP address and escape the limits:

- Each proxy adds the address it sees to `X-Forwarded-For`. nginx does not by default: set `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`.
- Node.js can only be reached through the proxies.

A number that is too high has the same effect. One that is too low puts all clients of the proxy under one limit. This option is separate from the `trust proxy` setting of Express.

### `MemoryStore`

`new MemoryStore({ maxKeys })` keeps at most `maxKeys` keys, 100,000 by default: three quarters for counters, the rest for scores. Expired keys are dropped.

### Writing a store

`MemoryStore` counts in one process. To run on several processes before the Redis store ships, pass your own object that implements `Store`, exported by `@egide-js/core`. A [Redis implementation](../examples/redis-store) is in the repository as a starting point. A store that lacks one of the five methods is refused at startup.

```ts ignore
interface Store {
  hit(key: string, max: number, windowMs: number): Promise<{ allowed: boolean; retryAfterMs: number }>;
  addScore(actor: string, points: number, halfLifeMs: number, ttlMs: number): Promise<number>;
  getScore(actor: string, halfLifeMs: number): Promise<number>;
  isolate(actor: string, ttlMs: number): Promise<void>;
  isIsolated(actor: string): Promise<boolean>;
}
```

| Method | Called | Must do |
| --- | --- | --- |
| `hit` | By every limit, `ipLimit` and route limits | Count one request and answer. See [`hit`](#hit) |
| `addScore` | After each incident | Add `points` to the score of `actor` after decaying it, and return the new score. See [Scores](#scores) |
| `getScore` | Not yet | Return the decayed score, or 0 |
| `isolate` | Not yet | Mark `actor` as isolated for `ttlMs`. A shorter isolation never cuts a running one short. Keep it apart from the score of the same actor |
| `isIsolated` | Not yet | Resolve to `true` while the isolation runs, `false` otherwise. Only exactly `true` will isolate: `1` or `"true"` will not |

`getScore`, `isolate` and `isIsolated` are called by the graduated responses planned for 0.4. Implement them now, so that your store does not break on upgrade.

#### `hit`

A limit of `{ max, per }` is GCRA: a burst of `max`, then one request every `windowMs / max`. Keep one timestamp per key, the theoretical arrival time `tat`, and for each call, with `interval = windowMs / max`:

1. `tat = max(tat, now)`, with `tat = now` for a key you do not know.
2. If `tat - now > windowMs - interval`, the request is refused: answer `{ allowed: false, retryAfterMs: tat - now - (windowMs - interval) }` rounded up to whole milliseconds, **and write nothing**. A refused request must not delay the retry.
3. Otherwise store `tat + interval`, let the key expire at that time, and answer `{ allowed: true, retryAfterMs: 0 }`.

Rules:

- **Atomic.** Two requests that arrive together must not both read the same `tat`. In Redis, use one script.
- **One clock.** Use the clock of the store (`TIME` in Redis), not that of the Node.js process: with several processes, their clocks differ.
- **Expiry.** A key must disappear once its debt is paid, or the store fills up with every IP address that ever called.
- **Keys.** They arrive hashed and prefixed (`ip:{hash}` for `ipLimit`, `rl:{route}:{hash}` for a route limit), and scores and isolations use the bare hash. Use them as they are. A fixed prefix of your own is fine; hashing, shortening or changing the case would merge or split limits. Scores and isolations of one actor share the same string, so keep them in separate key spaces.
- **Arguments.** Egide only passes a positive integer `max`, a positive `windowMs` and strings. Your store does not need to check them. `MemoryStore` does anyway, because a store that rejects on every call keeps the circuit open.

If `hit` resolves to something Egide cannot read, which means `allowed` is not exactly `true` or `false` (`"false"`, `0` and `undefined` included), the result is ignored as if the store were down. A `retryAfterMs` that is not a finite number gives `Retry-After: 1`.

#### Scores

On each incident, Egide calls `addScore(actor, points, halfLifeMs, ttlMs)` with a half-life of 10 minutes and `retentionDays` as the ttl. The new score is `old * 0.5 ^ (elapsed / halfLifeMs) + points`. A score that has decayed to 1 or less is dropped and the call answers 0. An entry lives for `ttlMs` at most, or until its score has decayed to 1: `halfLifeMs * log2(score)` after the write. Expire it in the store rather than sweeping. A non-finite answer is logged as a score of 0.

#### Time budget and failures

All the store calls of one request share `storeTimeoutMs`, 50 ms by default. Time with at least one call in flight counts, and calls made at the same time share the same wait. Make each method one round trip.

- A rejection, or a synchronous throw, is a failure. So is a timeout, unless the call started with less than half the budget left, which is blamed on the request rather than on the store.
- After a failure, Egide skips the store for 2 seconds, then lets one call through as a probe. A success closes the circuit again.
- A call that has no budget left is not made.
- Egide logs `store.unavailable` at most once a minute and goes on without limits and scores, except on routes with [`onStoreFailure: "refuse"`](limits.md#when-the-store-fails).
- An answer that arrives after the timeout is dropped. The store may still have counted the request.

#### Testing a store

[`store-contract.ts`](../packages/core/test/store-contract.ts) holds the `hit` checks that run against `MemoryStore` and against the Redis example: the burst, the refusal, the exact retry, the refill, and requests that arrive together. It is not published. Copy it into your tests and call `describeHitContract("MyStore", () => ({ store, close }))`; it uses real time, with windows under a second.

## Routes

`egide.guard({ prefix })` returns `get`, `post`, `put`, `patch` and `delete`. Each takes a path, the rules and the handler. A GET route also answers HEAD.

| Rule | Required | Meaning |
| --- | --- | --- |
| `who` | Yes | `"public"` for everybody, `"identified"` for any identified user, or a function that receives `{ user, input }` and returns `true` to let the request through. May be async |
| `input` | With path parameters | `{ params, query, body }`, each a Zod schema. Data without a schema is refused |
| `limit` | No | `{ max, per, onStoreFailure }` for this route, per user, or per IP address for anonymous callers: a burst of `max`, refilled at `max` per `per`, see [Known limits](limits.md#rate-limits). On a login route, set `ipLimit` too. `onStoreFailure` is `"allow"` (default) or `"refuse"`: when the store gives no answer, the route either runs without its limit or replies 503, see [When the store fails](limits.md#when-the-store-fails) |

### Schemas

- Objects must be `z.strictObject()`, at every level. `z.object()` silently drops unknown fields, so it is refused at startup.
- Types that accept anything are refused too, such as `z.any()`, `z.unknown()`, `z.record()`, `z.custom()` and `.catch()`. The startup error names the field and the fix.
- Checks and transforms are synchronous. An async `.refine()` or `.transform()` is refused at startup, or gives a 500 when Egide only sees the promise at run time. Do the check in `who` or in the handler: both may be async.
- Schemas from `zod/mini` work too, but not in a recursive schema. Read [Known limits](limits.md#what-stays-your-job) before you write a recursive schema.
- Path and query values are strings. Use `z.coerce.number()` for numbers and `z.stringbool()` for booleans (`z.coerce.boolean()` reads `"false"` as `true`).

`secret()` wraps a value so that it prints as `[secret]` in logs and JSON:

```ts
import { secret } from "@egide-js/core";
import { z } from "zod";

export const login = z.strictObject({
  email: z.email(),
  password: secret(z.string().min(12)),
});
// In the handler: input.body.password.reveal()
```

### What the handler returns

| Value | Response |
| --- | --- |
| `undefined` | 204, no body |
| `reply({ status, headers, body })` | That status, with the body as JSON |
| `notFound()` | The same 404 as an unknown route |
| Any other value | 200, as JSON |

Return `reply()` and `notFound()`, do not throw them: everything thrown gives a 500, unless `mapError` turns it into a response.

### Errors from your own code

When your services throw their own errors, such as "not found" or "email already taken", `mapError` turns them into responses in one place, instead of a `try`/`catch` in every handler:

```ts
import { notFound, reply, type Reply, type NotFound } from "@egide-js/core";

export class NotFoundError extends Error {}
export class ConflictError extends Error {
  constructor(readonly code: "email_taken" | "already_member") {
    super(code);
  }
}

// Pass it to createEgide({ ..., mapError }).
export function mapError(error: unknown): Reply | NotFound | undefined {
  if (error instanceof NotFoundError) {
    return notFound();
  }
  if (error instanceof ConflictError) {
    return reply({ status: 409, body: { error: error.code } });
  }
  return undefined;
}
```

- `mapError` only sees errors thrown by handlers. An error from `identify`, `who` or a schema always gives a 500, so that a refusal cannot be told apart from a missing record.
- It returns `notFound()`, a `reply()` with a 4xx status other than 404, or `undefined` to keep the 500. Only `notFound()` gives a 404 identical to an unknown route, so a 404 `reply()` is refused.
- Any other result gives a 500, and so does a throw or a promise: `mapError` is synchronous. The `internal.error` event then has `stage: "mapError"`, after the handler's own error.
- A mapped error is not logged. A `mapError` that maps too widely, such as every `Error` to a 400, hides bugs: map your own error classes only.
- Put in the body only what the client may see. `error.message` may quote user data.

## Responses sent by Egide

Checks run in this order, and the first one that fails answers:

| Check | Response |
| --- | --- |
| `ipLimit` | 429 `{"error":"rate_limited"}` with `Retry-After` |
| Route `limit` | 429 `{"error":"rate_limited"}` with `Retry-After` |
| Route `limit` with `onStoreFailure: "refuse"`, store down | 503 `{"error":"unavailable"}` with `Retry-After` |
| No user on a route that is not public | 401 `{"error":"unauthenticated"}` |
| `input`, body size and content type | 400 `{"error":"invalid_input"}` |
| `who` | 404 `{"error":"not_found"}` |

An error thrown by `identify`, `who`, the handler or a schema (in a `.refine()`, for example) gives a 500 `{"error":"internal"}`, and so does a result that JSON cannot represent. The details only go to `log`. Only handler errors can be mapped, with `mapError`.

## Log events

| `type` | When |
| --- | --- |
| `incident` | A limit was passed (`limit.exceeded`), the input was refused (`input.invalid`), `who` did (`access.denied`) or a route with `onStoreFailure: "refuse"` found the store down (`store.unavailable`, action `refuse`) |
| `internal.error` | Your code or Egide itself threw while a guarded route ran. `stage` says which |
| `app.error` | An error from your own middleware |
| `store.unavailable` | The store failed or was too slow. At most once a minute |
| `egide.unguarded_route` | A route or a body parser was added between `install()` and the first request. Every request gets a 500 |
| `egide.body_already_parsed` | Another parser read the body of a guarded route, which gets a 500 |

An incident carries the route pattern (`GET /notes/:id`), the hash of the user or IP address, the signal, a score, the action taken and the mode. For `limit.exceeded`, `limit` says which limit was passed: `"ip"` for `ipLimit`, `"route"` for the limit of the route. For `input.invalid`, the incident also lists the path and error code of up to 10 issues, and counts the undeclared fields without naming them. It holds no body, header, token or query value.

Incidents add points to the score of the caller: 5 for `input.invalid`, 15 for `limit.exceeded` and 25 for `access.denied`, halved every 10 minutes. In 0.1 the score is only logged; nothing acts on it yet.

By default an error is logged with its name only, since its message may quote user data. To send the whole error to your error tracker, pass a `log` function:

```ts
import type { LogEvent } from "@egide-js/core";

interface Reporter {
  captureException: (error: unknown) => void;
}

export function createLog(reporter: Reporter): (event: LogEvent) => void {
  return (event) => {
    if (event.type === "internal.error" || event.type === "app.error") {
      reporter.captureException(event.error);
    } else {
      process.stdout.write(`${JSON.stringify(event)}\n`);
    }
  };
}
```
