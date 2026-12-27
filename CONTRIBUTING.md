# Contributing

Source code, issues and pull requests live at https://github.com/valencesama47/Egide.

## Setup

Requirements: Node.js 24 or later and pnpm, at the version pinned in the `packageManager` field of `package.json` (`npm install --global pnpm@12`). Corepack is not bundled with Node.js 25 and later.

```sh
pnpm install
pnpm build
```

Build before linting or testing: typed lint and the `@egide-js/express` tests resolve `@egide-js/core` through its built type declarations.

## Commands

| Command | What it does |
| --- | --- |
| `pnpm build` | Compiles every package with `tsc -b` into `packages/*/dist` |
| `pnpm clean` | Removes build outputs and build info files |
| `pnpm typecheck` | Type-checks sources, tests, examples and scripts |
| `pnpm lint` | ESLint with typed rules, no warning allowed |
| `pnpm test` | Vitest with coverage (90% minimum in every published package) and type tests (`*.test-d.ts`) |
| `EGIDE_REDIS_URL=redis://127.0.0.1:6379 pnpm test` | Also runs the [Redis store example](examples/redis-store) tests, which are skipped without a server |
| `pnpm bench` | Measures what Egide adds to a request and fails above 5 ms at the 95th percentile. Needs a build |
| `pnpm check:package` | Checks the publish rules of every package (see below) |
| `pnpm changeset` | Adds a changeset for your change |

The repository uses TypeScript 7 for builds and the TypeScript 6 API for typed lint; see [docs/internals.md](docs/internals.md#tooling).

## Package rules

`scripts/check-package.mjs` enforces them in CI:

- no install-time script (`preinstall`, `install`, `postinstall`, `prepare`);
- peer dependencies use major ranges only (`^5`, `^7 || ^8`), and `workspace:^` between Egide packages. `zod` is the exception, at exactly `^4.5`: with older versions, a small nested body can block the process;
- `files` is exactly `["dist"]`, and `README.md` and `LICENSE` sit in the package directory;
- `@egide-js/core` has no runtime dependency (`dependencies`, `optionalDependencies` or bundled);
- ES modules only: `type` is `module`, `exports` uses subpath keys, every entry lists its `types` condition first, and no `require` or `module-sync` condition nor `.cjs` file is allowed;
- `engines.node` is set and `publishConfig.provenance` is `true`;
- `repository` is `{ "type": "git", "url": <same url as the root package.json>, "directory": "packages/<name>" }`, `homepage` starts with the repository web URL and `bugs.url` is its `/issues` page.

## Pull requests

- Branch from `main`; `main` is protected.
- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/): `feat:`, `fix:`, `refactor:`, `test:`, `docs:`, `chore:`, `security:`.
- Every new behavior and every bug fix comes with a test.
- Add a changeset (`pnpm changeset`) when a published package changes. Before 1.0, describe breaking changes under a "Breaking" heading and use a minor bump.
- CI runs on Node.js 24 and 26, in this order: install, build, lint, typecheck, tests with coverage, benchmark, pack, publint, arethetypeswrong, package rules, then `pnpm audit` on production and on all dependencies. A separate job lints the workflow files with [actionlint](https://github.com/rhysd/actionlint); run it locally with `docker run --rm -v "$PWD:/repo:ro" -w /repo rhysd/actionlint@sha256:b1934ee5f1c509618f2508e6eb47ee0d3520686341fec936f3b79331f9315667 -no-color` (same image digest as CI).

Report security issues privately, as described in [SECURITY.md](SECURITY.md).
