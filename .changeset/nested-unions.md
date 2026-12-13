---
"@egide-js/core": minor
"@egide-js/express": minor
---

Require `zod` 4.5 or a later 4.x. With earlier versions, a nested body of about 1 KB can block the process on a route with a recursive `z.union()`. Recursive `zod/mini` schemas have the same problem and are refused at startup.

Input schemas are checked synchronously, and async refinements and transforms are refused: do these checks in `who` or in the handler. Zod 4.5.0 to 4.6.7 can accept invalid input in async mode when the options of a union share a recursive schema that holds an async check.
