# Bank API

A small bank protected by [Egide](../../README.md): customers read and rename their accounts and send money to each other. Data stays in memory.

## Run it

From the root of the repository, with Node.js 24 or later:

```sh
pnpm install
pnpm build
cd examples/bank-api
cp .env.example .env # then fill in EGIDE_HASH_KEY
pnpm start
```

The server prints an account id and a token for Alice and for Bob. Read Alice's account with her token, then with Bob's:

```sh
curl -i -H "Authorization: Bearer <token>" http://127.0.0.1:3000/accounts/<id of Alice's account>
```

Alice gets her account. Bob gets the same 404 as for a route that does not exist, and the server logs an `access.denied` incident.

## Routes

| Route | Who | Limit |
| --- | --- | --- |
| `GET /accounts` | Any customer, for their own accounts | |
| `GET /accounts/:id` | The owner | |
| `PATCH /accounts/:id` | The owner | |
| `GET /accounts/:id/transfers` | The owner | |
| `POST /transfers` | The owner of the source account | 5 per minute |
| `GET /exchange-rates` | Everybody | 10 per minute |
| `GET /health` | Everybody, outside Egide | |

A limit counts per customer, or per IP address for anonymous callers. All routes but `/health` also share a limit of 300 requests per minute and IP address.

The routes are declared in [src/app.ts](src/app.ts). The exception for `/health` is in [src/unguarded.ts](src/unguarded.ts), which the [ESLint config](eslint.config.js) reads too.

## Attacks

[test/attacks.test.ts](test/attacks.test.ts) attacks the API over HTTP. [test/startup.test.ts](test/startup.test.ts) covers the last two rows, the developer mistakes, in small separate apps.

| Attack | Result |
| --- | --- |
| Bob reads Alice's account | 404, identical to an unknown route except for the date. Also in `observe` mode |
| Bob renames Alice's account or takes money from it | 404, nothing changes |
| Alice sends `isAdmin`, `balance` or a negative amount | 400, nothing changes |
| Alice sends a sixth transfer within a minute | 429 in `enforce` mode, only logged in `observe` mode |
| An anonymous caller changes `X-Forwarded-For` to escape the limit | 429, the socket address counts |
| An anonymous caller sends invalid input to learn about a private route | 401, the input is not checked |
| A developer forgets `who` | Does not compile. In JavaScript, the app does not start |
| A developer adds a route outside Egide | The app does not start |

Run them from the root of the repository with `pnpm vitest run --project bank-api`.

## What a real API needs on top

Authentication, a database whose transfers run in a transaction, and TLS. Egide does none of these. `who` runs before the handler, so a write to a database must check the owner again inside its transaction. With several processes, each `MemoryStore` counts on its own, so the limits apply per process.
