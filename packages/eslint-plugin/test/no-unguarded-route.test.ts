import { METHODS } from "node:http";
import { RuleTester } from "eslint";
import tseslint from "typescript-eslint";
import { describe, it } from "vitest";
import plugin from "../src/index.js";

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const rule = plugin.rules["no-unguarded-route"];
const js = new RuleTester();
const cjs = new RuleTester({ languageOptions: { sourceType: "commonjs" } });
const script = new RuleTester({ languageOptions: { sourceType: "script" } });
const ts = new RuleTester({ languageOptions: { parser: tseslint.parser } });

const APP = 'import express from "express";\nconst app = express();\n';
const ROUTER = 'import express from "express";\nconst app = express();\nconst router = express.Router();\n';

const inApp = (name: string, code: string, ...allow: string[]): RuleTester.ValidTestCase => ({
  name,
  code: `${APP}${code}`,
  options: [{ allow }],
});
const inRouter = (name: string, code: string, ...allow: string[]): RuleTester.ValidTestCase => ({
  name,
  code: `${ROUTER}${code}`,
  options: [{ allow }],
});
const refused = (test: RuleTester.ValidTestCase, ...messageIds: string[]): RuleTester.InvalidTestCase => ({
  ...test,
  errors: messageIds.map((messageId) => ({ messageId })),
});

const VERBS = ["get", "post", "put", "patch", "delete", "head", "options", "all", "m-search"];

describe("route methods", () => {
  js.run("no-unguarded-route", rule, {
    valid: [
      inApp("a setting", 'app.get("port");'),
      inApp("a setting is not the app", 'app.get("registry").get("/debug", handler);'),
      inApp("an unknown method name", 'app[method]("/debug", handler);'),
      inApp("arguments that are not shown", "app.get(...args);"),
      inApp("a route without a handler", 'app.route("/debug");'),
      inApp("an error handler", 'app.get("/debug", (error, req, res, next) => next(error));'),
      inApp("a declared error handler", 'app.get("/debug", fail);\nfunction fail(error, req, res, next) { next(error); }'),
      inApp("a guard", 'const guard = egide.guard();\nguard.get("/accounts", { who: "public" }, handler);'),
      inApp("another object", 'cache.get("/debug", handler);'),
    ],
    invalid: [
      ...VERBS.map((verb) => refused(inApp(verb, `app[${JSON.stringify(verb)}]("/debug", handler);`), verb === "all" ? "route" : "listableRoute")),
      {
        name: "reports the method name",
        code: `${APP}app\n  .use(cors())\n  .get("/debug", handler);`,
        errors: [
          {
            message:
              'GET /debug is not guarded. Declare it with egide.guard(), list "GET /debug" in allowUnguarded and in the allow option of this rule, or mark each handler with egide.unguarded().',
            line: 5,
            column: 4,
          },
        ],
      },
      {
        name: "a path that cannot be listed",
        code: `${APP}app.get("/{*all}", handler);`,
        errors: [
          {
            message:
              "GET /{*all} is not guarded. Declare it with egide.guard(), or mark each handler with egide.unguarded().",
          },
        ],
      },
      {
        name: "an unknown path",
        code: `${APP}app.get(path, handler);`,
        errors: [
          {
            message: "This GET route is not guarded. Declare it with egide.guard(), or mark each handler with egide.unguarded().",
          },
        ],
      },
      refused(inApp("a method name in a constant", 'const verb = "get";\napp[verb]("/debug", handler);'), "listableRoute"),
      refused(inApp("chained calls", 'app.get("/a", handler).post("/b", handler);'), "listableRoute", "listableRoute"),
      refused(inApp("calls chained on a setting", 'app.set("etag", false).disable("x-powered-by").get("/a", handler);'), "listableRoute"),
      refused(inApp("route()", 'app.route("/debug").get(handler).post(handler);'), "listableRoute", "listableRoute"),
      refused(inApp("route() in a variable", 'const debug = app.route("/debug");\ndebug.get(handler);'), "listableRoute"),
      refused(inApp("a rest parameter is not counted", 'app.get("/debug", (a, b, c, ...rest) => {});'), "listableRoute"),
      refused(inApp("an optional call", 'app?.get("/debug", handler);'), "listableRoute"),
      refused(inApp("app.router", 'app.router.get("/debug", handler);'), "listableRoute"),
      refused(inApp("a handler after unknown arguments", "app.get(...args, handler);"), "route"),
      refused(inRouter("a router", 'router.get("/debug", handler);'), "route"),
    ],
  });
});

describe("Express objects", () => {
  const route = 'app.get("/debug", handler);';
  js.run("no-unguarded-route", rule, {
    valid: [
      { name: "another package", code: `import express from "fastify";\nconst app = express();\n${route}` },
      { name: "an undeclared app", code: route },
      { name: "a shadowed app", code: `${APP}function read(app) { ${route} }` },
      { name: "a shadowed express", code: `${APP}function read(express) { const app = express(); ${route} }` },
      { name: "a shadowed namespace member", code: `${APP}express.Router();\nfunction read(express) { const app = express.Router(); ${route} }` },
      { name: "one function of two", code: `import express from "express";\nconst create = fast ? () => express() : load;\nconst app = create();\n${route}` },
      { name: "a computed key", code: `import express from "express";\nconst context = { [app]: express() };\ncontext.app.get("/debug", handler);` },
      { name: "a computed key in a pattern", code: `import express from "express";\nconst { [Router]: create } = express;\nconst app = create();\n${route}` },
      { name: "a variable that takes its own route", code: `import express from "express";\nlet app = express.Router();\napp = app.route("/debug");\n${route}` },
      { name: "a shadowed require", code: `const require = load;\nconst app = require("express")();\n${route}` },
      { name: "a variable with another value", code: `import express from "express";\nlet app = express();\napp = other;\n${route}` },
      { name: "a variable without a value", code: `let app;\n${route}` },
      { name: "a conditional assignment", code: `import express from "express";\nlet app;\napp ??= express();\n${route}` },
      { name: "a variable defined by itself", code: `let app = other;\nlet other = app;\n${route}` },
      { name: "a loop variable", code: `for (const app of apps) { ${route} }` },
      { name: "a destructured default", code: `import express from "express";\nconst { app = express() } = options;\n${route}` },
      { name: "a function that calls itself", code: `function create() { return create(); }\nconst app = create();\n${route}` },
      { name: "an async function", code: `import express from "express";\nconst create = async () => express();\nconst app = create();\n${route}` },
      { name: "another export", code: `import { json } from "express";\nconst app = json();\n${route}` },
    ],
    invalid: [
      ...[
        ["a renamed default import", 'import web from "express";\nconst app = web();'],
        ["a default import by name", 'import { default as web } from "express";\nconst app = web();'],
        ["a namespace import", 'import * as web from "express";\nconst app = web.default();'],
        ["an alias", 'import express from "express";\nconst web = express;\nconst first = web();\nconst app = first;'],
        ["a later assignment", 'import express from "express";\nlet app;\napp = express();'],
        ["null first", 'import express from "express";\nlet app = null;\napp = express();'],
        ["two assignments", 'import express from "express";\nlet app = express();\napp = express();'],
        ["a choice", 'import express from "express";\nconst app = first ? express() : express();'],
        ["an assignment as a value", 'import express from "express";\nlet copy;\nconst app = (copy = express());'],
        ["a local function", 'import express from "express";\nfunction create() { const made = express(); made.use(cors()); return made; }\nconst app = create();'],
        ["a local arrow function", 'import express from "express";\nconst create = () => express();\nconst app = create();'],
        ["an object literal", 'import express from "express";\nconst context = { app: express() };\nconst { app } = context;'],
        ["chained calls", 'import express from "express";\nconst app = express().use(cors());'],
      ].map(([name, code]) => ({ name: name ?? "", code: `${code ?? ""}\n${route}`, errors: [{ messageId: "listableRoute" }] })),
      ...[
        ["express.Router()", 'import express from "express";\nconst app = express.Router();'],
        ["new Router()", 'import { Router } from "express";\nconst app = new Router();'],
        ["a named import", 'import { Router } from "express";\nconst app = Router({ mergeParams: true });'],
        ["a renamed import", 'import { Router as createRouter } from "express";\nconst app = createRouter();'],
        ["a namespace import", 'import * as express from "express";\nconst app = express.Router();'],
        ["a destructured import", 'import express from "express";\nconst { Router: create } = express;\nconst app = create();'],
        ["a destructuring assignment", 'import express from "express";\nlet Router;\n({ Router } = express);\nconst app = Router();'],
      ].map(([name, code]) => ({ name: `router: ${name ?? ""}`, code: `${code ?? ""}\n${route}`, errors: [{ messageId: "route" }] })),
    ],
  });

  const cjsCases = {
    valid: [{ name: "another module", code: `const app = require("./app")();\n${route}` }, { name: "a module that is not shown", code: `const app = require(name)();\n${route}` }],
    invalid: [
      { name: "require()", code: `const express = require("express");\nconst app = express();\n${route}`, errors: 1 },
      { name: "require() called at once", code: `const app = require("express")();\n${route}`, errors: 1 },
      { name: "a member of require()", code: `const app = require("express").Router();\n${route}`, errors: 1 },
      { name: "destructured require()", code: `const { Router, static: serve } = require("express");\nconst app = Router();\napp.use(serve("public"));`, errors: 1 },
    ],
  };
  cjs.run("no-unguarded-route (CommonJS)", rule, cjsCases);
  script.run("no-unguarded-route (script)", rule, cjsCases);
});

describe("static files", () => {
  js.run("no-unguarded-route", rule, {
    valid: [
      inApp("middleware", 'app.use(cors());\napp.use("/api", helmet(), handler);'),
      inApp("a nested router", 'app.use("/api", api);'),
      inApp("a local static()", "const serve = express.json;\napp.use(serve());"),
      inApp("marked", 'app.use(egide.unguarded(express.static("public")));'),
      inApp("marked in a variable", 'const files = egide.unguarded(express.static("public"));\napp.use("/docs", files);'),
      inApp("listed", 'app.use("/docs", express.static("docs"));', "/docs/*"),
      inApp("listed with a trailing slash", 'app.use("/docs/", express.static("docs"));', "/docs/*"),
      inApp("an unknown path that an entry could match", 'app.use(path, express.static("docs"));', "/docs/*"),
      inApp("not mounted", 'const files = express.static("public");'),
    ],
    invalid: [
      {
        name: "with a path",
        code: `${APP}app.use("/docs", express.static("docs"));`,
        errors: [
          {
            message:
              'Static files are not guarded. List "/docs/*" in allowUnguarded and in the allow option of this rule, or mark them with egide.unguarded().',
            column: 18,
          },
        ],
      },
      {
        name: "without a path",
        code: `${APP}app.use(express.static("public"));`,
        errors: [{ message: "Static files are not guarded. Mark them with egide.unguarded()." }],
      },
      refused(inApp("in a variable", 'const files = express.static("public");\napp.use(cors(), files);'), "staticFiles"),
      refused(inApp("in a list", 'app.use("/docs", [cors(), express.static("docs")]);'), "listableStaticFiles"),
      refused(inApp("several", 'app.use(express.static("a"), express.static("b"));', "/a/*"), "staticFiles", "staticFiles"),
      refused(inApp("another path", 'app.use("/doc", express.static("docs"));', "/docs/*"), "listableStaticFiles"),
      refused(inApp("a list of paths", 'app.use(["/docs"], express.static("docs"));', "/docs/*"), "staticFiles"),
      refused(inApp("an unknown path without entries", 'app.use(path, express.static("docs"));'), "staticFiles"),
      refused(inRouter("in a router", 'router.use("/docs", express.static("docs"));', "/docs/*"), "staticFiles"),
      {
        name: "a renamed import",
        code: 'import express, { static as serve } from "express";\nexpress().use(serve("public"));',
        errors: [{ messageId: "staticFiles" }],
      },
      refused(inApp("destructured", 'const { static: serve } = express;\napp.use(serve("public"));'), "staticFiles"),
    ],
  });
});

describe("egide.unguarded()", () => {
  js.run("no-unguarded-route", rule, {
    valid: [
      inApp("the handler", 'app.get("/debug", egide.unguarded(handler));'),
      inApp("every handler", 'app.get("/debug", egide.unguarded(first), [egide.unguarded(second), [egide.unguarded(third)]]);'),
      inApp("route()", 'app.route("/debug").all(egide.unguarded(first)).get(egide.unguarded(second));'),
      inApp("another name for the instance", 'app.get("/debug", this.security.unguarded(handler));'),
      inApp("destructured", 'const { unguarded: open } = egide;\napp.get("/debug", open(handler));'),
      inApp("unguarded as a parameter", 'export function declare({ unguarded }) { app.get("/debug", unguarded(handler)); }'),
      inApp("the result in a variable", 'const debug = egide.unguarded(handler);\napp.get("/debug", debug);'),
      inApp("the function itself, marked elsewhere", 'app.get("/debug", handler);\negide.unguarded(handler);\nfunction handler() {}'),
      inApp("an imported function", 'import { debug } from "./debug.js";\negide.unguarded(debug);\napp.get("/debug", debug);'),
      inApp("a member", 'import * as debug from "./debug.js";\negide.unguarded(debug.show);\napp.get("/debug", debug.show);'),
      inApp("an object literal", 'const handlers = { debug: egide.unguarded(handler) };\napp.get("/debug", handlers.debug);'),
      inApp("a list in a variable", 'const handlers = [egide.unguarded(handler)];\napp.get("/debug", ...handlers);'),
      inApp("a mapped list", 'app.get("/docs", ui.serve.map(egide.unguarded), ui.serve.map((serve) => egide.unguarded(serve)));'),
      inApp("a loop", 'for (const serve of ui.serve) egide.unguarded(serve);\napp.get("/docs", ui.serve);'),
      inApp("forEach()", 'const handlers = [first, second];\nhandlers.forEach((each) => { egide.unguarded(each); });\nui.serve.forEach(egide.unguarded);\napp.get("/docs", handlers, ui.serve);\nfunction first() {}\nfunction second() {}'),
      inApp("a function that marks", 'const open = (handler) => egide.unguarded(handler);\napp.get("/debug", open(handler));'),
      inApp("a route table", 'for (const [path, handler] of [["/a", egide.unguarded(first)]]) app.get(path, handler);'),
      inApp("a loop over marked handlers", 'for (const handler of [egide.unguarded(first)]) app.get("/debug", handler);'),
      inApp("forEach() over marked handlers", '[egide.unguarded(first)].forEach((handler) => app.get("/debug", handler));'),
      inApp("handlers as parameters", 'function add(path, handler, { other }, ...rest) { app.get(path, handler, other, rest, ...rest); }'),
      inApp("a member of an unknown value", 'for (const route of routes) app.get(route.path, route.handler, route.handlers[0]);'),
      inApp("an item of a list", 'const handlers = [egide.unguarded(first)];\napp.get("/debug", handlers[0], handlers[index]);'),
      inApp("an item of an object", 'const handlers = { first: egide.unguarded(first) };\napp.get("/debug", handlers[name]);'),
      inApp("a class field", 'class Server { show = egide.unguarded(handler); start() { app.get("/debug", this.show); } }'),
      inApp("a list that grows", 'let handlers = [];\nhandlers = [...handlers, egide.unguarded(first)];\nhandlers = [handlers, egide.unguarded(second)];\napp.get("/debug", handlers);\napp.use(handlers);\nhandlers.forEach(egide.unguarded);'),
      inApp("a choice", 'app.get("/debug", verbose ? egide.unguarded(first) : egide.unguarded(second));'),
      inRouter("a router", 'router.get("/debug", handler);\nrouter.use(express.static("public"));\napp.use(egide.unguarded(router));'),
      inRouter("a router marked in place", 'let open = express.Router();\nopen = egide.unguarded(open);\nopen.get("/debug", handler);\napp.use(open);'),
      inRouter("a router that may be marked", 'const open = flag ? egide.unguarded(express.Router()) : express.Router();\nopen.get("/debug", handler);'),
      inRouter("a router marked when created", 'const open = egide.unguarded(express.Router());\nopen.get("/debug", handler);'),
      inRouter("a router in a marked one", 'const outer = express.Router();\nouter.use("/in", router);\negide.unguarded(outer);\nrouter.get("/debug", handler);'),
      inRouter("a router in one that may be marked", 'const outer = flag ? egide.unguarded(express.Router()) : express.Router();\nouter.use(router);\nrouter.get("/debug", handler);'),
      inRouter("a router as a chain", 'app.use(egide.unguarded(express.Router().get("/debug", handler)));'),
      inRouter("a router from a function", 'function create() { const made = express.Router(); made.get("/debug", handler); return made; }\napp.use(egide.unguarded(create()));'),
    ],
    invalid: [
      refused(inApp("one handler of two", 'app.get("/debug", egide.unguarded(first), second);'), "listableRoute"),
      refused(inApp("one handler of a nested list", 'app.get("/debug", [egide.unguarded(first), [second]]);'), "listableRoute"),
      refused(inApp("an imported handler", 'import { list } from "./handlers.js";\napp.get("/debug", list);'), "listableRoute"),
      refused(inApp("a member of an imported module", 'import * as handlers from "./handlers.js";\nimport others from "./others.js";\nconst { list } = others;\napp.get("/a", handlers.list);\napp.get("/b", list);'), "listableRoute", "listableRoute"),
      refused(inApp("a list that grows", 'let handlers = [];\nhandlers = [...handlers, first];\napp.get("/debug", handlers);'), "listableRoute"),
      refused(inApp("one branch of two", 'app.get("/debug", verbose ? egide.unguarded(first) : second);'), "listableRoute"),
      refused(inApp("another function", 'app.get("/debug", egide.guarded(handler));'), "listableRoute"),
      refused(inApp("a wrapper of a marked function", 'app.get("/debug", wrap(egide.unguarded(handler)));'), "listableRoute"),
      refused(inApp("a mapped list without marks", 'app.get("/debug", handlers.map((handler) => wrap(handler)));'), "listableRoute"),
      refused(inApp("a loop over another list", 'for (const serve of ui.serve) egide.unguarded(serve);\napp.get("/docs", ui.setup);'), "listableRoute"),
      refused(inApp("forEach() without marks", 'ui.serve.forEach((serve) => { egide.unguarded(other); });\napp.get("/docs", ui.serve);'), "listableRoute"),
      refused(inApp("a list, which cannot be marked", 'app.get("/debug", egide.unguarded([handler]));'), "listableRoute"),
      refused(inApp("a sub-app, which cannot be marked", 'egide.unguarded(app);\napp.get("/debug", handler);'), "listableRoute"),
      refused(inRouter("another router", 'egide.unguarded(express.Router());\nrouter.get("/debug", handler);'), "route"),
      refused(inRouter("a router mounted in itself", 'router.use("/in", router);\nrouter.get("/debug", handler);'), "route"),
    ],
  });
});

describe("allow", () => {
  js.run("no-unguarded-route", rule, {
    valid: [
      inApp("a route", 'app.get("/health", handler);', "GET /health"),
      inApp("the root", 'app.get("/", handler);', "GET /"),
      inApp("a parameter", 'app.get("/pages/:page", handler);', "GET /pages/:page"),
      inApp("route()", 'app.route("/health").get(handler).head(handler);', "GET /health", "HEAD /health"),
      inApp("a constant", 'const PATH = "/health";\napp.get(PATH, handler);', "GET /health"),
      inApp("a constant in an object", 'const PATHS = { health: "/health" };\napp.get(PATHS.health, handler);', "GET /health"),
      inApp("a template", 'const BASE = "/api";\napp.get(`${BASE}/health`, handler);', "GET /api/health"),
      inApp("a concatenation", 'const BASE = "/api";\napp.get(BASE + "/health", handler);', "GET /api/health"),
      inApp("an unknown path that an entry could match", "app.get(path, handler);", "GET /health"),
      inApp("a template that an entry could match", "app.get(`/${name}`, handler);", "GET /health"),
      inRouter("the app or a router", 'const target = flag ? app : router;\ntarget.get("/health", handler);', "GET /health"),
      inApp("every method of all()", 'app.all("/health", handler);', ...METHODS.map((method) => `${method} /health`)),
      inApp("app.router", 'app.router.get("/health", handler);', "GET /health"),
      inApp("a path defined by itself", 'let path;\npath = path + "/a";\napp.get(path, handler);', "GET /health"),
      inRouter("a router below a listed path", 'router.get("/page", handler);\napp.use("/docs", router);', "/docs/*"),
      inRouter("a sub-app below a listed path", 'const admin = express();\nadmin.get("/page", handler);\napp.use("/admin", admin);', "/admin/*"),
      inRouter("a router as the handler of a listed route", 'router.get("/", handler);\napp.get("/health", router);', "GET /health"),
    ],
    invalid: [
      refused(inApp("another method", 'app.post("/health", handler);', "GET /health"), "listableRoute"),
      refused(inApp("a HEAD handler", 'app.head("/health", handler);', "GET /health"), "listableRoute"),
      refused(inApp("all()", 'app.all("/health", handler);\napp.route("/health").all(handler);', "GET /health"), "route", "route"),
      refused(inApp("route().all()", 'app.route("/health").all(handler);', ...METHODS.map((method) => `${method} /health`)), "route"),
      refused(inApp("another case", 'app.get("/Health", handler);', "GET /health"), "listableRoute"),
      refused(inApp("a trailing slash", 'app.get("/health/", handler);', "GET /health"), "listableRoute"),
      refused(inApp("a parameter that matches the path", 'app.get("/:page", handler);', "GET /health"), "listableRoute"),
      refused(inApp("a list of paths", 'app.get(["/health"], handler);', "GET /health"), "route"),
      refused(inApp("a RegExp", "app.get(/^.health$/, handler);", "GET /health"), "route"),
      refused(inApp("an unknown path with another method", "app.post(path, handler);", "GET /health"), "route"),
      refused(inApp("a route below a listed prefix", 'app.get("/docs/page", handler);', "/docs/*"), "listableRoute"),
      refused(inRouter("a router", 'router.get("/health", handler);\nrouter.get(path, handler);', "GET /health"), "route", "route"),
      refused(inRouter("a router also mounted elsewhere", 'router.get("/page", handler);\napp.use("/docs", router);\napp.use("/api", router);', "/docs/*"), "route"),
    ],
  });
});

describe("TypeScript", () => {
  const route = 'app.get("/health", handler);';
  const allow = [{ allow: ["GET /health"] }];
  ts.run("no-unguarded-route", rule, {
    valid: [
      { name: "a module that is not express", code: `import web = require("web");\nimport Alias = web.Express;\nconst app = web();\nconst other = Alias();\n${route}\nother.get("/debug", handler);` },
      { name: "a type of another package", code: `import type { Express } from "./types";\nfunction declare(app: Express) { ${route} }` },
      { name: "another type of express", code: `import type { Request } from "express";\nfunction declare(app: Request) { ${route} }` },
      { name: "a local type", code: `interface Express {}\nfunction declare(app: Express) { ${route} }` },
      { name: "a union", code: `import type { Express, Router } from "express";\nfunction declare(app: Express | Router) { ${route} }` },
      { name: "a keyword type", code: `function declare(app: any) { ${route} }` },
      { name: "a shadowed type", code: `import type { Express } from "express";\nfunction declare<Express>(app: Express) { ${route} }` },
      { name: "a qualified name of another package", code: `import web from "web";\nfunction declare(app: web.Express) { ${route} }` },
      { name: "a listed route", code: `import type { Express } from "express";\nfunction declare(app: Express) { ${route} }`, options: allow },
      { name: "a listed route on an app or a router", code: `import type { IRouter } from "express";\nfunction declare(app: IRouter) { ${route} }`, options: allow },
      { name: "a marked parameter", code: `import type { Router } from "express";\nfunction declare(app: Router) { ${route} return egide.unguarded(app); }` },
      { name: "a marked handler", code: `import type { Express } from "express";\nfunction declare(app: Express, egide: Egide) { app.get("/debug", egide.unguarded(handler) as RequestHandler); }` },
      { name: "an annotated router that is marked when created", code: `import { Router } from "express";\nconst app: Router = egide.unguarded(Router());\n${route}` },
    ],
    invalid: [
      ...["Express", "Application", "Router", "IRouter"].flatMap((type) => [
        { name: `import type ${type}`, code: `import type { ${type} } from "express";\nfunction declare(app: ${type}) { ${route} }`, errors: 1 },
        { name: `express.${type}`, code: `import express from "express";\nconst declare = (app: express.${type}) => { ${route} };`, errors: 1 },
      ]),
      { name: "a renamed type", code: `import { type Express as App } from "express";\nfunction declare(app: App) { ${route} }`, errors: 1 },
      { name: "a type or undefined", code: `import type { Express } from "express";\nfunction declare(app: Express | undefined) { ${route} }`, errors: 1 },
      { name: "a type or null", code: `import express, { type Express } from "express";\nlet app: Express | null = null;\napp = express();\n${route}`, errors: 1 },
      { name: "a this parameter", code: `import express from "express";\nexpress().get("/debug", function (this: void, req, res, next) {});`, errors: 1 },
      { name: "a type namespace", code: `import type * as web from "express";\nfunction declare(app: web.Express) { ${route} }`, errors: 1 },
      { name: "a parameter with a default", code: `import type { Express } from "express";\nfunction declare(app: Express = create()) { ${route} }`, errors: 1 },
      { name: "a variable with an imported value", code: `import type { Express } from "express";\nimport { created } from "./app";\nconst app: Express = created;\n${route}`, errors: 1 },
      { name: "a variable assigned later", code: `import type { Express } from "express";\nlet app: Express;\nbeforeEach(() => { app = create(); });\n${route}`, errors: 1 },
      { name: "a router takes no entry", code: `import type { Router } from "express";\nfunction declare(app: Router) { ${route} }`, options: allow, errors: [{ messageId: "route" }] },
      { name: "import = require()", code: `import express = require("express");\nconst app = express();\n${route}`, errors: 1 },
      { name: "assertions", code: `import express from "express";\nconst app = express() as unknown as Custom;\n(app!).get("/debug" as const, handler);`, errors: 1 },
    ],
  });
});
