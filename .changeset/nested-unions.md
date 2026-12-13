---
"@egide-js/core": minor
"@egide-js/express": minor
---

Fix a denial of service on routes with a recursive `z.union()`: a nested body of about 1 KB could block the process for seconds, because the time to count unknown keys doubled with each level.

### Breaking

`zod` 4.5 is now the oldest supported version. Earlier versions have the same problem in their own parser. So does `zod/mini` in every version unless it is configured otherwise, so recursive `zod/mini` schemas are refused at startup.

Input schemas are now checked synchronously, and async refinements and transforms are refused. Zod 4.5 and 4.6 accept invalid input in async mode when the options of a union share a recursive schema that holds an async check. Do these checks in `who` or in the handler.
