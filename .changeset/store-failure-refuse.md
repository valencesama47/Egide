---
"@egide-js/core": minor
"@egide-js/express": minor
---

Add `onStoreFailure: "refuse"` to the `limit` of a route. When the store fails, times out or answers something Egide cannot read, that route replies 503 `{"error":"unavailable"}` with `Retry-After: 2` instead of running without its limit, and neither `who` nor the handler runs. Use it on logins, password resets and code checks. The default, `"allow"`, is the current behavior, and `ipLimit` does not take the option.

Each refusal logs an incident with the new signal `store.unavailable` and the new action `refuse`, a score of 0 and nothing written to the store. A `log` function or an alert that switches on `signal` or `action` needs a case for them. In `observe` mode the incident is logged and the request goes on.
