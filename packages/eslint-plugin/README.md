# @egide-js/eslint-plugin

ESLint plugin for [Egide](https://github.com/valencesama47/Egide). Its rule shows in the editor which Express routes `egide.install(app)` would refuse at startup.

Pre-release: the API may still change before 0.1.

Requires Node.js 24 or later and ESLint 10 as a peer dependency. TypeScript files need the parser of `typescript-eslint`, without type information.

## Usage

```sh
npm install --save-dev eslint @egide-js/eslint-plugin
```

```js
// eslint.config.js
import egide from "@egide-js/eslint-plugin";
import { defineConfig } from "eslint/config";

export default defineConfig(egide.configs.recommended);
```

The recommended config registers the plugin as `egide` and reports `egide/no-unguarded-route` as an error.

## `no-unguarded-route`

Reported, on an app or a router created by `express` or typed as `Express`, `Application`, `Router` or `IRouter`:

```js
app.get("/debug", handler); // and every other method, all() included
app.route("/debug").post(handler);
router.get("/debug", handler);
app.use("/files", express.static("files"));
```

Accepted:

```js
app.get("/debug", egide.unguarded(handler)); // every handler needs the mark
app.use(egide.unguarded(router)); // with every route of the router
app.use(egide.unguarded(express.static("public")));
app.use("/api", somethingElse);
```

The last line is accepted because the rule cannot tell a router from a middleware. Middleware with a path, even written inline, is left to `install()`, which checks both.

### The `allow` option

Takes the same entries as [`allowUnguarded`](https://github.com/valencesama47/Egide/tree/main/packages/express#allowunguarded), with the same meaning: `"GET /health"` for a route of the app itself, `"/docs/*"` for what is mounted at `/docs`. Share one array to keep both in sync:

```js
// unguarded.js
export const allowUnguarded = ["GET /health", "/docs/*"];
```

```js
// eslint.config.js
import { allowUnguarded } from "./unguarded.js";

export default defineConfig(egide.configs.recommended, {
  rules: { "egide/no-unguarded-route": ["error", { allow: allowUnguarded }] },
});
```

Pass the same array to `createEgide({ allowUnguarded })`. Node.js must be able to load the shared file from both places.

A path that the file does not show, such as a function parameter, is accepted when an entry could match it and reported otherwise.

### What it cannot see

The rule reads one file at a time and stays silent when it does not know what a variable holds. The check of `install()` is the one that protects the app.

Not reported:

- an app or a router from another file without a type annotation, or kept in a property such as `this.app`
- a handler that is a function parameter, a loop variable or a property of one
- a route added with a computed method name
- `app.use(someMiddleware, express.static("docs"))` when `allow` has an entry such as `"/docs/*"`, since the first argument could be a path
- `param()` callbacks, body parsers and the mounting of a sub-app, which `install()` checks

Reported by mistake:

- a handler or a router marked in another file
- a router passed to a function that takes a `Router` and declares routes on it, when the caller marks it or mounts it under a listed path
- a list of marked handlers built with `filter()` or `concat()`
- a mark made through `egide.unguarded.bind()` or a helper imported from another file

In these cases, mark the handler where the route is declared, or disable the rule on that line.

License: MIT
