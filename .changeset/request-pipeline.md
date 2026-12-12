---
"@egide-js/core": minor
---

Add the request pipeline for adapters: `createPipeline()` from `@egide-js/core/adapter` runs the seven checks of a guarded request (IP limit, identify, route limit, 401, input validation, `who`, handler) and returns the status, headers and pre-serialized body to send. `notFoundOutcome()` gives adapters the canonical 404 for unknown routes, and `internal.error` events gain two stages: `input`, for a schema callback or body read that throws, and `pipeline`, for a failure in Egide, the store or an injected callback, which `run()` answers with a 500 instead of rejecting.
