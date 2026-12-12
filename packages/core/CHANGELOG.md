# @egide-js/core

## 0.1.0

### Minor Changes

- [#6](https://github.com/valencesama47/Egide/pull/6) [`67b7049`](https://github.com/valencesama47/Egide/commit/67b704975b5786ea82ab14ea9a1dc1e9e308ec6b) Thanks [@valencesama47](https://github.com/valencesama47)! - Add the core primitives: the public types, `secret()`, `reply()` and `notFound()`. Option validation, keyed hashing, client IP resolution, reply reading and the JSON event logger are available to adapters from `@egide-js/core/adapter`.

- [#8](https://github.com/valencesama47/Egide/pull/8) [`4ccec8d`](https://github.com/valencesama47/Egide/commit/4ccec8d94454d62f19f1b88801a23b7b6e6013ba) Thanks [@valencesama47](https://github.com/valencesama47)! - Add `MemoryStore`, an in-memory store for a single process with a `maxKeys` cap shared by rate counters, scores and isolations. Adapters get `createStoreGuard()` from `@egide-js/core/adapter`, which gives each request one store time budget and skips a failing store for a short cool-down.

- [#9](https://github.com/valencesama47/Egide/pull/9) [`7a77d36`](https://github.com/valencesama47/Egide/commit/7a77d3657d4b27f4349e306e8213c519fdbbe42c) Thanks [@valencesama47](https://github.com/valencesama47)! - Add the route types (`RouteRules`, `Handler`, `GuardMethod`, `InferInput`): `who` is required, and `user` is non-null in `who` and in the handler of a private route. Adapters get `defineRoute()` and `assertStrictSchema()` from `@egide-js/core/adapter`, which refuse at startup any Zod schema that could let an undeclared field through, such as `z.object`, `z.record` or `z.any`.

## 0.0.1

### Patch Changes

- [#4](https://github.com/valencesama47/Egide/pull/4) [`0f3a8cd`](https://github.com/valencesama47/Egide/commit/0f3a8cd5a7e728d6c63fb621bd43e63461795c51) Thanks [@valencesama47](https://github.com/valencesama47)! - First release through the CI pipeline, with npm provenance. No code change.
