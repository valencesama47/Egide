# @egide-js/express

## 0.2.0

### Minor Changes

- [#30](https://github.com/valencesama47/Egide/pull/30) [`e0cd733`](https://github.com/valencesama47/Egide/commit/e0cd7335c208647bb11f54c05bec5ba91286f857) Thanks [@valencesama47](https://github.com/valencesama47)! - Add the `mapError` option, which turns an error thrown by a handler into a response in one place: `notFound()`, a `reply()` with a 4xx status other than 404, or `undefined` to keep the 500. Errors from `identify`, `who` and schemas are never mapped, and a mapped error is not logged. When `mapError` throws, returns a promise or returns anything else, the request gets a 500 and an `internal.error` event with the new stage `"mapError"`; a `log` function that switches on every stage needs a case for it.

- [#29](https://github.com/valencesama47/Egide/pull/29) [`60a727d`](https://github.com/valencesama47/Egide/commit/60a727d5926fbb7da3f5c4d4b0909250ee6cc43f) Thanks [@valencesama47](https://github.com/valencesama47)! - Add `who: "identified"`, which lets in any identified user and gives the handler a non-null `user`. An anonymous caller gets a 401, as with a `who` function. The docs and examples now use it instead of `who: () => true`, which keeps working.

### Patch Changes

- Updated dependencies [[`e0cd733`](https://github.com/valencesama47/Egide/commit/e0cd7335c208647bb11f54c05bec5ba91286f857), [`6efb8be`](https://github.com/valencesama47/Egide/commit/6efb8beecb97237ce791a3e10f60188a9054ddf2), [`7f2b81c`](https://github.com/valencesama47/Egide/commit/7f2b81c837402fa68b0baf74479c4e8e385a61b9), [`60a727d`](https://github.com/valencesama47/Egide/commit/60a727d5926fbb7da3f5c4d4b0909250ee6cc43f)]:
  - @egide-js/core@0.2.0

## 0.1.0

### Minor Changes

- [#11](https://github.com/valencesama47/Egide/pull/11) [`1ded38d`](https://github.com/valencesama47/Egide/commit/1ded38dfc6d3199d16d075461954edd9cf2f23be) Thanks [@valencesama47](https://github.com/valencesama47)! - Add the Express 5 adapter: `createEgide()` returns `guard()`, which declares routes, and `install(app)`, which mounts them with the canonical 404 and 500 handlers. Errors raised outside guarded routes are logged as an `app.error` event, and `reply()` refuses the `Connection`, `Keep-Alive`, `Trailer` and `Upgrade` headers.

- [#17](https://github.com/valencesama47/Egide/pull/17) [`d6b329a`](https://github.com/valencesama47/Egide/commit/d6b329a0f185ae816143a7011a6f75041d60b035) Thanks [@valencesama47](https://github.com/valencesama47)! - Require `zod` 4.5 or a later 4.x. With earlier versions, a nested body of about 1 KB can block the process on a route with a recursive `z.union()`. Recursive `zod/mini` schemas have the same problem and are refused at startup.
  
  Input schemas are checked synchronously, and async refinements and transforms are refused: do these checks in `who` or in the handler. Zod 4.5.0 to 4.6.7 can accept invalid input in async mode when the options of a union share a recursive schema that holds an async check.

- [#12](https://github.com/valencesama47/Egide/pull/12) [`ae30b3e`](https://github.com/valencesama47/Egide/commit/ae30b3ec68f52a86d01f2046e52e7faef63036ce) Thanks [@valencesama47](https://github.com/valencesama47)! - `install()` refuses an app that holds a route outside of guards, unless it is listed in the `allowUnguarded` option or marked with `egide.unguarded()`. It also refuses the body parsers of Express in front of guarded routes, marked or not. What is added after `install()` is checked on the first request, which then blocks the app with 500 responses and `egide.unguarded_route` events.

- [#16](https://github.com/valencesama47/Egide/pull/16) [`90d420c`](https://github.com/valencesama47/Egide/commit/90d420c8b37f9c5a8fd0e14a6fbdb63b0d479f62) Thanks [@valencesama47](https://github.com/valencesama47)! - `createEgide()`, rate limits and `MemoryStore` refuse unknown options, so a typo such as `ipLimits` cannot silently drop a limit. Adapters pass the names of their own options to `resolveCoreOptions()`. `limit.exceeded` incidents have a `limit` field, `"ip"` or `"route"`, that says which limit was passed.

### Patch Changes

- Updated dependencies [[`67b7049`](https://github.com/valencesama47/Egide/commit/67b704975b5786ea82ab14ea9a1dc1e9e308ec6b), [`1ded38d`](https://github.com/valencesama47/Egide/commit/1ded38dfc6d3199d16d075461954edd9cf2f23be), [`4ccec8d`](https://github.com/valencesama47/Egide/commit/4ccec8d94454d62f19f1b88801a23b7b6e6013ba), [`d6b329a`](https://github.com/valencesama47/Egide/commit/d6b329a0f185ae816143a7011a6f75041d60b035), [`2e414a0`](https://github.com/valencesama47/Egide/commit/2e414a0d40e67dea052bab1acd52728f61e1ba93), [`7a77d36`](https://github.com/valencesama47/Egide/commit/7a77d3657d4b27f4349e306e8213c519fdbbe42c), [`ae30b3e`](https://github.com/valencesama47/Egide/commit/ae30b3ec68f52a86d01f2046e52e7faef63036ce), [`90d420c`](https://github.com/valencesama47/Egide/commit/90d420c8b37f9c5a8fd0e14a6fbdb63b0d479f62)]:
  - @egide-js/core@0.1.0

## 0.0.1

### Patch Changes

- [#4](https://github.com/valencesama47/Egide/pull/4) [`0f3a8cd`](https://github.com/valencesama47/Egide/commit/0f3a8cd5a7e728d6c63fb621bd43e63461795c51) Thanks [@valencesama47](https://github.com/valencesama47)! - First release through the CI pipeline, with npm provenance. No code change.
- Updated dependencies [[`0f3a8cd`](https://github.com/valencesama47/Egide/commit/0f3a8cd5a7e728d6c63fb621bd43e63461795c51)]:
  - @egide-js/core@0.0.1
