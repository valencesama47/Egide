---
"@egide-js/core": minor
"@egide-js/express": minor
---

`install()` refuses an app that holds a route outside of guards, unless it is listed in the `allowUnguarded` option or marked with `egide.unguarded()`. It also refuses the body parsers of Express in front of guarded routes, marked or not. What is added after `install()` is checked on the first request, which then blocks the app with 500 responses and `egide.unguarded_route` events.
