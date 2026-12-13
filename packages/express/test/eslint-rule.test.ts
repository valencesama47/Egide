import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import plugin from "@egide-js/eslint-plugin";
import { Linter } from "eslint";
import type { Express } from "express";
import { describe, expect, it } from "vitest";
import { setup } from "./helpers.js";

const require = createRequire(import.meta.url);
const requireFromExpress = createRequire(require.resolve("express"));
const routerVersion = (requireFromExpress("router/package.json") as { version: string }).version;
// Entries such as "/docs/*" need router 2.3.
const hasRawPath = Number(routerVersion.split(".")[1]) >= 3;

const PRELUDE = `const express = require("express");
const app = express();
const router = express.Router();
const handler = (req, res) => { res.send("unguarded"); };
`;

function isRefusedByRule(code: string, allow: string[]): boolean {
  const messages = new Linter().verify(code, [
    plugin.configs.recommended,
    { languageOptions: { sourceType: "commonjs" }, rules: { "egide/no-unguarded-route": ["error", { allow }] } },
  ]);
  expect(messages.filter(({ ruleId }) => ruleId !== "egide/no-unguarded-route")).toEqual([]);
  return messages.length > 0;
}

function isRefusedByInstall(code: string, allowUnguarded: string[]): boolean {
  const { egide } = setup({ allowUnguarded });
  const declare = compileFunction(`${code}\nreturn app;`, ["require", "egide"]) as (...args: unknown[]) => Express;
  const app = declare(require, egide);
  try {
    egide.install(app);
    return false;
  } catch (error) {
    expect((error as Error).message).toContain("not guarded");
    return true;
  }
}

describe("the ESLint rule and install() agree", () => {
  it.each<[string, boolean, string, string[]?]>([
    ["a route", true, 'app.get("/debug", handler);'],
    ["a setting", false, 'app.get("etag");'],
    ["a listed route", false, 'app.get("/health", handler);', ["GET /health"]],
    ["a listed route in a template", false, 'const base = "/api";\napp.get(`${base}/health`, handler);', ["GET /api/health"]],
    ["a listed app.route()", false, 'app.route("/health").get(handler).post(handler);', ["GET /health", "POST /health"]],
    ["a partly listed app.route()", true, 'app.route("/health").get(handler).post(handler);', ["GET /health"]],
    ["app.all() with one entry", true, 'app.all("/health", handler);', ["GET /health"]],
    ["a marked handler", false, 'app.get("/debug", egide.unguarded(handler));'],
    ["a handler marked afterwards", false, 'app.get("/debug", handler);\negide.unguarded(handler);'],
    ["nested marked handlers", false, 'app.get("/debug", [egide.unguarded(handler), [egide.unguarded(handler)]]);'],
    ["one marked handler of two", true, 'app.get("/debug", egide.unguarded((req, res, next) => { next(); }), handler);'],
    ["mapped handlers", false, 'app.get("/debug", [handler].map((each) => egide.unguarded(each)));'],
    ["a list that grows", false, 'let list = [];\nlist = [...list, egide.unguarded(handler)];\nlist = [list, egide.unguarded(handler)];\napp.get("/debug", list);'],
    ["middleware in a list that grows", false, "let list = [];\nlist = [...list, (req, res, next) => { next(); }];\napp.use(list);"],
    ["a router marked in place", false, 'let open = express.Router();\nopen = egide.unguarded(open);\nopen.get("/debug", handler);\napp.use(open);'],
    ["a route table", false, 'for (const [path, show] of [["/debug", egide.unguarded(handler)]]) app.get(path, show);'],
    ["a loop over marked handlers", false, 'for (const show of [egide.unguarded(handler)]) app.get("/debug", show);'],
    ["forEach() over marked handlers", false, '[egide.unguarded(handler)].forEach((show) => { app.get("/debug", show); });'],
    ["app.router", true, 'app.router.get("/debug", handler);'],
    ["an error handler", false, 'app.get("/debug", (error, req, res, next) => { next(error); });'],
    ["an error handler with a default", true, 'app.get("/debug", (error, req, res, next = handler) => { next(error); });'],
    ["a router", true, 'router.get("/debug", handler);\napp.use(router);'],
    ["a router with an entry for its route", true, 'app.get("/health", handler);\nrouter.get("/health", handler);\napp.use(router);', ["GET /health"]],
    ["a marked router", false, 'router.get("/debug", handler);\napp.use(egide.unguarded(router));'],
    ["a router in a marked one", false, 'const inner = express.Router().get("/debug", handler);\nrouter.use("/inner", inner);\napp.use(egide.unguarded(router));'],
    ["middleware", false, "app.use((req, res, next) => { next(); });"],
    ["static files", true, 'app.use(express.static("public"));'],
    ["static files with a path", true, 'app.use("/docs", express.static("docs"));'],
    ["static files in a router", true, 'router.use(express.static("docs"));\napp.use("/docs", router);'],
    ["marked static files", false, 'app.use(egide.unguarded(express.static("public")));'],
  ])("%s", (_name, refused, snippet, allow = []) => {
    const code = `${PRELUDE}${snippet}`;
    expect({ rule: isRefusedByRule(code, allow), install: isRefusedByInstall(code, allow) }).toEqual({
      rule: refused,
      install: refused,
    });
  });

  it.runIf(hasRawPath).each<[string, boolean, string]>([
    ["listed static files", false, 'app.use("/docs/", express.static("docs"));'],
    ["a listed router", false, 'router.get("/page", handler);\napp.use("/docs", router);'],
    ["a listed sub-app", false, 'const docs = express();\ndocs.get("/page", handler);\napp.use("/docs", docs);'],
    ["a listed router mounted twice", true, 'router.get("/page", handler);\napp.use("/docs", router);\napp.use("/api", router);'],
    ["a route below the prefix", true, 'app.use("/docs", express.static("docs"));\napp.get("/docs/page", handler);'],
  ])("%s", (_name, refused, snippet) => {
    const code = `${PRELUDE}${snippet}`;
    expect({ rule: isRefusedByRule(code, ["/docs/*"]), install: isRefusedByInstall(code, ["/docs/*"]) }).toEqual({
      rule: refused,
      install: refused,
    });
  });

  it.each([
    "GET /", "GET /health/", "GET /a/:id", "GET /a.b/~c", "M-SEARCH /a", "/docs/*", "/docs//*", "/a/b/*", "GET /...",
    "", "/health", "get /health", "ALL /health", "GET  /health", "GET health", "GET /docs/*", "GET /{*all}", "GET /caf%C3%A9",
    "GET //", "GET /a//b", "GET /a//", "GET /.", "GET /../a", "GET /:__proto__", "GET /:1", "GET /a\n", "/*", "//*", "/./*",
    "/a///*", "/s{tatic}/*", "/:any/*", "/docs/*/",
  ])("on the entry %j", (entry) => {
    const accepts = (check: () => unknown): boolean => {
      try {
        check();
        return true;
      } catch {
        return false;
      }
    };
    expect(accepts(() => isRefusedByRule(PRELUDE, [entry]))).toBe(accepts(() => setup({ allowUnguarded: [entry] })));
  });
});
