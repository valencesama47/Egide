---
"@egide-js/core": minor
---

Refuse a weak `hashKey` at startup: a key with fewer than 10 distinct characters, such as `"k".repeat(32)`, or one that contains a placeholder word (`change`, `example`, `placeholder`, `replace`, `secret`, `default`), such as a value copied from an `.env.example` file. The error does not quote the key.

To migrate, generate a new key with `openssl rand -hex 32`. Changing the key restarts rate counters and scores from zero, and new log hashes no longer match old ones.
