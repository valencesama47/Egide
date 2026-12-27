# Redis store

An implementation of the Egide `Store` on Redis 7 or later, to run Egide on several processes. It is an example, not a published package: copy [`src/redis-store.ts`](src/redis-store.ts) and adapt it. The rules a store follows are in [Writing a store](../../docs/configuration.md#writing-a-store).

```ts
import { createEgide } from "@egide-js/express";
import { Redis } from "ioredis";
import { RedisStore } from "./redis-store.ts";

const redis = new Redis(process.env.REDIS_URL);

const egide = createEgide({
  mode: "enforce",
  store: new RedisStore(redis),
  // ...
});
```

- `hit` is one script on one key, with the clock of the Redis server.
- Keys carry the prefix `egide:` by default. Pass `{ prefix }` to share the server.
- A Redis error rejects the call, so Egide goes on without limits, or refuses on the routes with `onStoreFailure: "refuse"`. Give the client a short `commandTimeout` and a small `maxRetriesPerRequest`: Egide stops waiting after `storeTimeoutMs` anyway, but a client that queues commands while offline would pile them up.

## Tests

They run the same `hit` checks as `MemoryStore` ([`store-contract.ts`](../../packages/core/test/store-contract.ts)) and need a server:

```sh
docker run --rm -p 6379:6379 redis:7-alpine
EGIDE_REDIS_URL=redis://127.0.0.1:6379 pnpm vitest run --project redis-store
```

Without `EGIDE_REDIS_URL` they are skipped. CI sets it.
