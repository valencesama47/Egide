---
"@egide-js/core": minor
---

Add `MemoryStore`, an in-memory store for a single process with a `maxKeys` cap shared by rate counters, scores and isolations. Adapters get `createStoreGuard()` from `@egide-js/core/adapter`, which gives each request one store time budget and skips a failing store for a short cool-down.
