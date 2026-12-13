---
"@egide-js/core": minor
"@egide-js/express": minor
---

`createEgide()`, rate limits and `MemoryStore` refuse unknown options, so a typo such as `ipLimits` cannot silently drop a limit. Adapters pass the names of their own options to `resolveCoreOptions()`. `limit.exceeded` incidents have a `limit` field, `"ip"` or `"route"`, that says which limit was passed.
