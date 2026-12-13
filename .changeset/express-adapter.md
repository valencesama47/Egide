---
"@egide-js/core": minor
"@egide-js/express": minor
---

Add the Express 5 adapter: `createEgide()` returns `guard()`, which declares routes, and `install(app)`, which mounts them with the canonical 404 and 500 handlers. Errors raised outside guarded routes are logged as an `app.error` event, and `reply()` refuses the `Connection`, `Keep-Alive`, `Trailer` and `Upgrade` headers.
