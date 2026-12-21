# Configuration

## `createEgide(options)`

An invalid value or an unknown option throws at startup.

| Option | Required | Default | Meaning |
| --- | --- | --- | --- |
| `mode` | Yes | | `"enforce"`, or `"observe"` to log what the rate limits would block without blocking. See [Observe mode](observe-mode.md) |
| `store` | Yes | | Where counters and scores are kept: `new MemoryStore()` |
| `hashKey` | Yes | | Secret used to hash user ids and IP addresses. Generate it with `openssl rand -hex 32`. A key shorter than 32 bytes, with fewer than 10 distinct characters, or containing one of the placeholder words `change`, `example`, `placeholder`, `replace`, `secret` or `default` is refused |
| `trustProxy` | Yes | | How to find the client IP, see below |
| `identify` | Yes | | Receives the Express request and returns the user, `{ id: string, ... }`, or `null` for an anonymous caller. May be async. It runs before the body is read |
| `ipLimit` | No | None | `{ max, per }`: requests per IP address, all guarded routes together |
| `allowUnguarded` | No | `[]` | Routes allowed outside Egide, see [Routes outside Egide](../packages/express/README.md#routes-outside-egide) |
| `bodyLimit` | No | `102400` | Largest request body, in bytes |
| `storeTimeoutMs` | No | `50` | Time that one request may spend waiting for the store, in milliseconds |
| `retentionDays` | No | `30` | Longest time a score is kept. `MemoryStore` drops it earlier, once it has decayed to almost nothing |
| `log` | No | JSON on stdout | Receives every event, see [Log events](#log-events) |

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

## Routes

`egide.guard({ prefix })` returns `get`, `post`, `put`, `patch` and `delete`. Each takes a path, the rules and the handler. A GET route also answers HEAD.

| Rule | Required | Meaning |
| --- | --- | --- |
| `who` | Yes | `"public"` for everybody, `"identified"` for any identified user, or a function that receives `{ user, input }` and returns `true` to let the request through. May be async |
| `input` | With path parameters | `{ params, query, body }`, each a Zod schema. Data without a schema is refused |
| `limit` | No | `{ max, per }` for this route, per user, or per IP address for anonymous callers. On a login route, [set `ipLimit` too](limits.md#rate-limits) |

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

Return `reply()` and `notFound()`, do not throw them: everything thrown gives a 500.

## Responses sent by Egide

Checks run in this order, and the first one that fails answers:

| Check | Response |
| --- | --- |
| `ipLimit` | 429 `{"error":"rate_limited"}` with `Retry-After` |
| Route `limit` | 429 `{"error":"rate_limited"}` with `Retry-After` |
| No user on a route that is not public | 401 `{"error":"unauthenticated"}` |
| `input`, body size and content type | 400 `{"error":"invalid_input"}` |
| `who` | 404 `{"error":"not_found"}` |

An error thrown by `identify`, `who`, the handler or a schema (in a `.refine()`, for example) gives a 500 `{"error":"internal"}`, and so does a result that JSON cannot represent. The details only go to `log`.

## Log events

| `type` | When |
| --- | --- |
| `incident` | A limit was passed (`limit.exceeded`), the input was refused (`input.invalid`) or `who` did (`access.denied`) |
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
