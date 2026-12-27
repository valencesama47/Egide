---
"@egide-js/core": minor
---

Replace fixed rate-limit windows with GCRA. A limit of `{ max, per }` now lets in a burst of `max`, then one request every `per / max`, so a client can no longer send `max` requests at the end of a window and `max` more at the start of the next. `Retry-After` is the exact time until the next request passes, and a refused request no longer delays it.

Breaking: `Store.hit()` changes from `hit(key, windowMs): { count, resetMs }` to `hit(key, max, windowMs): { allowed, retryAfterMs }`. A store of your own must keep one timestamp per key and apply GCRA atomically; `MemoryStore` is the reference. The `HitResult` type is exported. A store that answers anything but a boolean `allowed` is treated as unavailable, so limits are skipped.

Migration: with `MemoryStore` nothing changes, apart from the burst and refill behavior above. Counters start from zero on upgrade.
