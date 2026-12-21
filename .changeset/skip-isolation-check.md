---
"@egide-js/core": patch
---

Stop checking isolations on every request of an identified user. Nothing isolates an actor before graduated responses ship, and with a network store the check cost a round trip per request and used up part of the store time budget of the rate limits that follow. A request that raises no incident now makes one store call per configured limit and no other. A custom store that already holds isolations no longer blocks those actors.
