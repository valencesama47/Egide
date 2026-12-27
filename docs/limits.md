# Known limits

What Egide 0.1 does not do, or does in a way that may surprise you. The limits of the startup check are in the [Express README](../packages/express/README.md#what-the-check-cannot-see), those of the lint rule in the [ESLint plugin README](../packages/eslint-plugin/README.md#what-it-cannot-see).

## What stays your job

- **Authentication.** Egide trusts what `identify` returns.
- **The `who` rules.** Egide makes sure that each route has one, not that it is right. `who: "identified"` lets in every identified user, so a route that reads or changes one user's data needs a function that checks ownership.
- **What the handler returns.** It is sent as is. If you return a database row with a `passwordHash` column, the client gets it. Pick the fields to send.
- **Denial of service.** The limits slow down abuse, but each request still reaches Node.js. Keep a proxy or a CDN in front.
- **Recursive schemas.** Some of them take Zod a time that doubles with each level of the input, so a body of a few hundred bytes can block the process. In a recursive schema, do not copy the value in `z.preprocess()`, and do not recurse on both sides of a `.pipe()` or a `z.intersection()`. Egide refuses recursive `zod/mini` schemas at startup for the same reason, but does not detect the other cases.

## Access rules

- `who` and the handler run one after the other. The owner of a record can change in between, so check it again in the transaction of a sensitive write.
- A refusal gets the same 404 as an unknown route, but not at the same speed: `who` often reads the database first. Someone who measures response times may tell the two apart. Random ids make this useless.
- The 404 hides whether a record exists, not whether a route does. A 400, 401 or 429 shows that the route is declared.

## Rate limits

- A route without `limit` is only covered by `ipLimit`, and by nothing if you did not set it.
- On a public route such as a login or a password reset, a route limit counts a signed-in caller per account, not per IP address. Someone with eight accounts gets eight times the limit to guess passwords. Set `ipLimit` as well, which counts every request of an IP address.
- A limit is a burst of `max` that refills one request every `per / max` (GCRA). With `max: 60, per: "1m"`, a client can send 60 requests at once, then one per second. Two windows can no longer be added up at their boundary: never more than `max` at the same instant. Over a longer time the bound is `max + t * max / per` in any interval of `t`, so up to `2 * max - 1` in one `per` for a client that spends its burst, waits, and spends what has refilled. With `max: 5, per: "15m"`, that is 5 guesses at once, then one every 3 minutes.
- IPv6 addresses count by /64 block. A customer with a larger block, such as a /56, can use 256 separate limits.
- People behind one company or mobile network may share an IP address. Keep `ipLimit` high and use route limits, which count per user once identified.
- An app that listens on a Unix socket sees no IP address, so all clients share one `ipLimit` and all anonymous callers one route limit, whatever `trustProxy` is. Node.js prints a warning.

## `MemoryStore`

- Counters live in the memory of one process. With four processes, a limit of 5 lets up to 20 requests through. A Redis store is planned for 0.3, see the [roadmap](roadmap.md).
- A restart resets every counter and score.
- When it is full, it drops the counters that have gone longest without a request, so their limits start again from zero.

## When the store fails

If a store of your own fails or is too slow, Egide logs `store.unavailable` and goes on **without rate limits and scores** until it answers again. After a failure, it waits 2 seconds before trying the store again. Validation and `who` still apply. Refusing every request would turn a store failure into a failure of your API.

For a route where the limit is the main defense, such as a login, a password reset or a code check, an outage is a window of unlimited guesses. Add `onStoreFailure: "refuse"` to its limit:

```ts
guard.post("/login", {
  input: { body: LoginBody },
  who: "public",
  limit: { max: 5, per: "15m", onStoreFailure: "refuse" },
}, handler);
```

While the store has no answer, that route replies 503 `{"error":"unavailable"}` with `Retry-After: 2`, before the body is read and before `who` runs. Other routes keep the default. Each refusal logs an incident with the signal `store.unavailable` and the action `refuse`, so it is not confused with a 429. It adds nothing to the score of the caller, who did nothing wrong. In `observe` mode the incident is logged and the request goes on.

`ipLimit` has no such option: it covers every route, so refusing would take the whole API down with the store. A store value that Egide cannot read counts as a failure too.

## `hashKey` and personal data

- The checks on `hashKey` only catch keys typed by hand or copied from an example file. A key that passes them is not proven random: generate it with `openssl rand -hex 32` and keep it out of git.
- Changing `hashKey` changes every hash. Counters and scores start again from zero, and the new logs can no longer be matched with the old ones.
- Hashes are pseudonyms, not anonymous data: whoever has the key can check whether a hash belongs to a given user. Treat the logs as personal data.
- `retentionDays` covers the scores in the store. How long you keep the logs is up to you.

## Requests and responses

- `who` and the handler receive `user` and `input`, not `req` and `res`. Put what they need from the request, such as a tenant, in the user that `identify` returns.
- JSON bodies only, read in full before the handler. No forms, file uploads or streams: serve those routes [outside Egide](../packages/express/README.md#routes-outside-egide).
- JSON responses only: `reply()` refuses a `Content-Type` header, and a Buffer is sent as JSON.
- `bodyLimit` is the same for all routes.
- Express 5 only, on Node.js 24 or later, as ES modules.
