---
"@egide-js/core": minor
"@egide-js/express": minor
---

Add the `mapError` option, which turns an error thrown by a handler into a response in one place: `notFound()`, a `reply()` with a 4xx status other than 404, or `undefined` to keep the 500. Errors from `identify`, `who` and schemas are never mapped, and a mapped error is not logged. When `mapError` throws, returns a promise or returns anything else, the request gets a 500 and an `internal.error` event with the new stage `"mapError"`; a `log` function that switches on every stage needs a case for it.
