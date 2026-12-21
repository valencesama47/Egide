---
"@egide-js/core": minor
"@egide-js/express": minor
---

Add `who: "identified"`, which lets in any identified user and gives the handler a non-null `user`. An anonymous caller gets a 401, as with a `who` function. The docs and examples now use it instead of `who: () => true`, which keeps working.
