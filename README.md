# Egide

Egide enforces access rules on Node.js APIs and reacts in steps to abnormal behavior.

> Status: 0.1, the first usable version, with an Express adapter. Until 1.0, a minor version may change the API: read the changelog of each package before you upgrade.

## What it does

Every route is declared through `guard`, with a schema for its input and a mandatory `who` rule:

- strict input validation with Zod: undeclared fields are rejected;
- access control on every route: business code runs only when `who` returns exactly `true`, and a denied request gets the same 404 as an unknown route;
- rate limits per user, or per IP for anonymous callers;
- a startup check that refuses to run when an Express route bypasses `guard`, plus an ESLint rule that flags it in the editor;
- an `observe` mode that logs what limits would have blocked, without blocking.

What comes next, starting with less friction in 0.2 and a Redis store in 0.3, is in the [roadmap](docs/roadmap.md).

In a local benchmark (`pnpm bench`: small JSON bodies, `MemoryStore`, one request at a time), the 95th percentile of response times grows by about 0.05 ms compared with plain Express. Your own `identify` and `who` come on top.

Egide does not authenticate users (your application does), and it is not a firewall or a DDoS protection.

## Packages

| Package | Description |
| --- | --- |
| [`@egide-js/core`](packages/core) | Framework-agnostic rules, validation and limits. No runtime dependency, `zod` as a peer |
| [`@egide-js/express`](packages/express) | Express 5 adapter |
| [`@egide-js/eslint-plugin`](packages/eslint-plugin) | ESLint rule against Express routes declared outside Egide |

All packages are ES modules with type declarations and require Node.js 24 or later.

## Documentation

- [Getting started](docs/getting-started.md), also [in French](docs/fr/guide.md)
- [Configuration](docs/configuration.md): options, rules, responses and log events
- [Observe mode](docs/observe-mode.md): set rate limits on real traffic before enforcing them
- [Known limits](docs/limits.md)
- [Bank API](examples/bank-api): an example application, with tests that attack it
- [Redis store](examples/redis-store): a `Store` on Redis, as a starting point for your own
- [Internals](docs/internals.md): tooling choices and the Express router internals Egide depends on
- [Releasing](docs/releasing.md)
- [Contributing](CONTRIBUTING.md)
- [Security policy](SECURITY.md)

## Feedback

Bugs and questions go to [GitHub issues](https://github.com/valencesama47/Egide/issues). Security issues must be reported privately, see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
