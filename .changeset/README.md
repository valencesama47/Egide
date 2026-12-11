# Changesets

Every pull request that changes a published package adds a changeset:

```sh
pnpm changeset
```

All `@egide-js/*` packages are versioned together (fixed group). Before 1.0, a breaking change is a minor bump and must be described under a "Breaking" heading in the changeset.
