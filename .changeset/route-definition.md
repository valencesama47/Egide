---
"@egide-js/core": minor
---

Add the route types (`RouteRules`, `Handler`, `GuardMethod`, `InferInput`): `who` is required, and `user` is non-null in `who` and in the handler of a private route. Adapters get `defineRoute()` and `assertStrictSchema()` from `@egide-js/core/adapter`, which refuse at startup any Zod schema that could let an undeclared field through, such as `z.object`, `z.record` or `z.any`.
