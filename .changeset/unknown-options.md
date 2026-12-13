---
"@egide-js/core": minor
"@egide-js/express": minor
---

`createEgide()` refuses unknown options, so a typo such as `ipLimits` no longer drops a limit silently. Rate limits and `MemoryStore` refuse unknown keys too. Adapters pass the names of their own options to `resolveCoreOptions()`. A `limit.exceeded` incident now has a `limit` field, `"ip"` or `"route"`, that says which limit was passed.
