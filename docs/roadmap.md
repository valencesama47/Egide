# Roadmap

Where Egide is going, and why in this order. Versions have no dates: each one ships when it is ready and reviewed.

## Goal

Make broken access control hard to ship in a Node.js API. Reading another user's data by changing an id is the first risk on the OWASP API Security Top 10. Egide's answer is that every route declares who may call it and what input it accepts, and the app does not start when a route forgets.

Three principles hold in every version:

- **Secure by default.** Forgetting something refuses the request or stops the app. It never opens access.
- **Small surface.** A feature that cannot be explained in a few lines of documentation waits.
- **Real use decides.** The order below comes from writing applications with Egide, and it changes with feedback.

## 0.1: access rules for Express (released)

- A mandatory `who` rule on every route, and the same 404 for a refusal as for an unknown route
- Strict input validation with Zod
- Rate limits per user, or per IP address for anonymous callers, and an `observe` mode to tune them
- A startup check and an ESLint rule against routes that bypass Egide
- An in-memory store for a single process

## 0.2: less friction

A first application built with the public documentation showed what gets in the way. 0.2 fixes it before the API settles:

- **HTTP errors from business code.** Today anything a handler throws becomes a 500, so apps wrap every handler to turn their own errors into a 404 or a 409.
- **The request where it is needed.** Handlers only receive the user and the validated input, so reading a header, for example to revoke a token on logout, needs a detour through `identify`.
- **Load once.** `who` often loads the record it checks, and the handler loads it again.
- **Less to write** for the common cases: path parameters, and routes open to any signed-in user.
- **A refused weak `hashKey`**, such as a placeholder copied from an example file.

Some of these change the API. The changelog will give a migration line for each.

## 0.3: several processes

- **A Redis store.** Today counters live in the memory of one process, so with four processes a limit of 5 lets up to 20 requests through. This is what most deployments need before they can use Egide.

## 0.4: react to abnormal behavior

Egide already gives each caller a risk score, but nothing uses it yet. 0.4 turns it into a defense: an attacker who probes ids, replays requests or scans routes gets slowed down, then cut off, without the application writing that logic.

- Graduated responses as the score grows: slow down, ask to sign in again, isolate
- Traps that normal clients never touch: fake routes, fields, records and keys
- `onAlert` and `onReauth` hooks for the application
- `observe` mode for all of it: the signals count, nothing happens to the caller
- Each response tested against the attacks it targets: enumeration of ids, credential stuffing, route scanning, scraping

## Later, to be confirmed

These depend on demand:

- **A per-request data budget** for Prisma, to limit how many records one request can read. It starts as an experiment.
- **A command line tool** to list routes and their rules.

## 1.0

1.0 comes when:

- the API has been stable through at least one minor version;
- Egide runs in production in projects other than its own examples;
- the Redis store is available;
- graduated responses and traps have shipped and hold up against the attacks above.

Until then, a minor version may change the API.

## After 1.0: other frameworks

Adapters for Fastify, NestJS or Hono come only once Egide is mature on Express. The core package does not depend on Express, so the work is possible, but each adapter doubles what has to be tested and secured. Doing it before the defenses are proven would spread a young design across several frameworks.

## Have a say

Open an [issue](https://github.com/valencesama47/Egide/issues) to ask for a feature, to say which of these matters to you, or to describe what got in your way. Report security issues privately, see [SECURITY.md](../SECURITY.md).
