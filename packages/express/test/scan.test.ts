import { createServer, METHODS } from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import type { LogEvent } from "@egide-js/core";
import express, { type ErrorRequestHandler, type Express, type RequestHandler, type Router } from "express";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { EgideOptions } from "../src/index.js";
import { closeAfterTest, listen, setup, start, type User } from "./helpers.js";

const requireFromExpress = createRequire(createRequire(import.meta.url).resolve("express"));
const routerVersion = (requireFromExpress("router/package.json") as { version: string }).version;
// The mount path is on the layer from router 2.3 on.
const hasRawPath = Number(routerVersion.split(".")[1]) >= 3;

type Setup = (app: Express, unguarded: <T extends (...args: never[]) => unknown>(handler: T) => T) => void;

const UNGUARDED_BODY = "unguarded";
const answer: RequestHandler = (_req, res) => {
  res.send(UNGUARDED_BODY);
};
const passThrough: RequestHandler = (_req, _res, next) => {
  next();
};
const onError: ErrorRequestHandler = (error, _req, _res, next) => {
  next(error);
};
const withId = { input: { params: z.strictObject({ id: z.string() }) }, who: "public" } as const;

function routerWith(declare: (router: Router) => void): Router {
  const router = express.Router();
  declare(router);
  return router;
}

/** A wrapper like the ones of OpenTelemetry, which leaves the replaced function in __original. */
function shim<T extends (...args: never[]) => unknown>(original: T): T {
  const wrapper = (...args: Parameters<T>): unknown => original(...args);
  return Object.defineProperty(wrapper, "__original", { value: original }) as unknown as T;
}

/**
 * The error of install(), or "" when the app is accepted. The guarded routes are GET /accounts/:id,
 * POST /accounts, POST /accounts/import and POST /orders/:id.
 */
function refusal(declare: Setup, allowUnguarded: string[] = []): string {
  const { egide } = setup({ allowUnguarded });
  const guard = egide.guard({ prefix: "/accounts" });
  guard.get("/:id", withId, () => "guarded");
  guard.post("/", { who: "public" }, () => "guarded");
  guard.post("/import", { who: "public" }, () => "guarded");
  egide.guard({ prefix: "/orders" }).post("/:id", withId, () => "guarded");
  const app = express();
  declare(app, egide.unguarded);
  try {
    egide.install(app);
    return "";
  } catch (error) {
    return (error as Error).message;
  }
}

/** Express 4 sets regexp on its layers, and no slash. */
function foreignRouter(): Router {
  const router = express.Router().use(answer);
  Reflect.deleteProperty(router.stack[0] as object, "slash");
  return router;
}

/** The indented lines of one section of the error, without the advice that ends it. */
function found(message: string, title: string): string[] {
  const lines = message.split("\n");
  const start = lines.indexOf(`${title}:`);
  if (start === -1) {
    return [];
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => !line.startsWith("  "));
  return (end === -1 ? rest : rest.slice(0, end)).slice(0, -1).map((line) => line.trim());
}

const NOT_GUARDED = "not guarded";
const BODY_PARSER = "body parser in front of guarded routes";
const COVERS = "allowUnguarded entry that covers a guarded route";
const UNUSED = "allowUnguarded entry that matches nothing on the app";

describe("allowUnguarded option", () => {
  it.each([
    ["GET /health", "must be an array of strings"],
    [null, "must be an array of strings"],
    [[1], "must be an array of strings"],
    [[""], 'entry "" must look like'],
    [["/health"], 'entry "/health" must look like "GET /health" or "/static/*"'],
    [["get /health"], 'entry "get /health" must look like'],
    [["ALL /health"], 'entry "ALL /health" must look like'],
    [["GET  /health"], 'allowUnguarded path must be a string starting with "/"'],
    [["GET health"], 'allowUnguarded path must be a string starting with "/"'],
    [["GET /static/*"], 'allowUnguarded path "/static/*": segment "*" is not supported'],
    [["GET /{*all}"], 'segment "{*all}" is not supported'],
    [["GET /caf%C3%A9"], 'segment "caf%C3%A9" is not supported'],
    [["/*"], 'entry "/*" would allow the whole app'],
    [["//*"], 'entry "//*" would allow the whole app'],
    [["/s{tatic}/*"], 'segment "s{tatic}" is not supported'],
    [["/:any/*"], "a prefix cannot hold parameters"],
  ])("refuses %j", (allowUnguarded, message) => {
    expect(() => setup({ allowUnguarded } as unknown as Partial<EgideOptions<User>>)).toThrow(message);
  });
});

describe("routes outside guards", () => {
  it.each<[string, Setup, string[], string[]]>([
    ["an unlisted route", (app) => app.get("/debug", answer), [], ["GET /debug"]],
    ["a parameter that matches a listed path", (app) => app.get("/:x", answer), ["GET /health"], ["GET /:x"]],
    ["a wildcard", (app) => app.get("/{*all}", answer), ["GET /health"], ["GET /{*all}"]],
    ["a RegExp path", (app) => app.get(/^\/health$/, answer), ["GET /health"], ["GET /^\\/health$/"]],
    ["a list of paths", (app) => app.get(["/health", "/debug"], answer), ["GET /health"], ["GET [/health, /debug]"]],
    ["a list of one path", (app) => app.get(["/health"], answer), ["GET /health"], ["GET [/health]"]],
    ["another case", (app) => app.get("/Health", answer), ["GET /health"], ["GET /Health"]],
    ["a trailing slash", (app) => app.get("/health/", answer), ["GET /health"], ["GET /health/"]],
    ["an encoded character", (app) => app.get("/%68ealth", answer), ["GET /health"], ["GET /%68ealth"]],
    ["another method", (app) => app.post("/health", answer), ["GET /health"], ["POST /health"]],
    ["app.all()", (app) => app.all("/health", answer), [], ["ALL /health"]],
    [
      "an unlisted method of app.route()",
      (app) => app.route("/health").get(answer).post(answer).delete(answer),
      ["GET /health"],
      ["POST /health", "DELETE /health"],
    ],
    ["route.all()", (app) => app.route("/health").all(answer), ["GET /health"], ["ALL /health"]],
    ["an explicit HEAD handler", (app) => app.route("/health").get(answer).head(answer), ["GET /health"], ["HEAD /health"]],
    ["use() on a listed route path", (app) => app.use("/health", answer), ["GET /health"], ["use"]],
    ["a handler next to a marked one", (app, mark) => app.get("/a", mark(passThrough), answer), [], ["GET /a"]],
    [
      "the second of two routes with the same path",
      (app, mark) => app.get("/a", mark(passThrough)).get("/a", answer),
      [],
      ["GET /a"],
    ],
    [
      "a handler with the name of an Egide one",
      (app) => app.get("/a", Object.defineProperty(() => undefined, "name", { value: "sendNotFound" })),
      [],
      ["GET /a"],
    ],
  ])("refuses %s", (_case, declare, allowUnguarded, expected) => {
    const offenders = found(refusal(declare, allowUnguarded), NOT_GUARDED);
    expect(offenders).toHaveLength(expected.length);
    for (const [index, start] of expected.entries()) {
      expect(offenders[index]?.startsWith(start)).toBe(true);
    }
  });

  it.each<[string, Setup, string[]]>([
    ["a listed route", (app) => app.get("/health", answer), ["GET /health"]],
    ["a listed route with a parameter", (app) => app.get("/docs/:page", answer), ["GET /docs/:page"]],
    ["the root path", (app) => app.get("/", answer), ["GET /"]],
    ["every listed method", (app) => app.route("/a").get(answer).post(answer), ["GET /a", "POST /a"]],
    ["all(), with every method listed", (app) => app.all("/a", answer), METHODS.map((method) => `${method} /a`)],
    ["a route of marked handlers", (app, mark) => app.all("/a", mark(passThrough), mark(answer)), []],
    ["an error handler next to a marked handler", (app, mark) => app.get("/a", mark(answer), onError), []],
  ])("accepts %s", (_case, declare, allowUnguarded) => {
    expect(refusal(declare, allowUnguarded)).toBe("");
  });

  it("refuses param callbacks, which can answer before the guards", () => {
    const declare: Setup = (app) => {
      app.param("id", answer);
      app.use(routerWith((router) => router.param("name", answer)));
    };
    expect(found(refusal(declare), NOT_GUARDED)).toEqual(['param "id"', 'param "name" in a nested router']);
    expect(refusal((app, mark) => app.param("id", mark(answer)))).toBe("");
  });
});

describe.skipIf(hasRawPath)("a mount entry before router 2.3", () => {
  it("is refused with the way out", () => {
    const message = /^egide: allowUnguarded entry "\/static\/\*" needs router 2\.3 or later \(express 5\.\d+\.\d+, router 2\.[0-2]\.\d+\), update the router package/;
    expect(refusal((app) => app.use("/static", answer), ["GET /a", "/static/*"])).toMatch(message);
    expect(refusal((app) => app.get("/a", answer), ["GET /a", "/static/*"])).toMatch(message);
  });

  it("is advised against an unknown path", () => {
    expect(refusal((app) => app.use("/a", answer))).toContain("Update the router package to 2.3 or later to see the unknown paths.");
  });
});

describe.runIf(hasRawPath)("a mount entry", () => {
  it.each<[string, unknown]>([
    ["another path", "/files"],
    ["a longer path", "/static/public"],
    ["a parameter", "/:any"],
    ["a parameter below the prefix", "/static/:any"],
    ["a parameter above it", "/:any/egide-probe"],
    ["a wildcard", "/{*all}"],
    ["an optional end", "/s{tatic}"],
    ["an optional middle", "/st{at}ic"],
    ["an optional parameter in the segment", "/static{-:any}"],
    ["an optional parameter in front", "{/:tenant}/static"],
    ["an optional whole", "{/static}"],
    ["a list of paths", ["/static", "/admin"]],
    ["a list of one path", ["/static"]],
    ["a list inside a list", [["/static", "/admin"]]],
    ["another case", "/Static"],
    ["an optional fixed part in front", "{/admin}/static"],
    ["a RegExp", /^\/(static|admin)/],
    ["an empty path", ""],
  ])("does not let /static/* cover %s", (_case, path) => {
    const message = refusal((app) => app.use(path as string, answer), ["/static/*"]);
    expect(found(message, NOT_GUARDED)).toHaveLength(1);
    expect(found(message, UNUSED)).toEqual(['"/static/*"']);
  });

  it.each(["/:x/b", "/a/:x", "/a{/b}", "{/a}/b", "/a"])("does not let /a/b/* cover %s", (path) => {
    expect(found(refusal((app) => app.use(path, answer), ["/a/b/*"]), NOT_GUARDED)).toHaveLength(1);
  });

  it.each<[string, Setup]>([
    ["static files", (app) => app.use("/static", express.static(import.meta.dirname))],
    ["a trailing slash", (app) => app.use("/static/", answer)],
    ["a router", (app) => app.use("/static", routerWith((router) => router.get("/:any", answer)))],
    ["a sub-app", (app) => app.use("/static", express().get("/a", answer))],
    ["several layers at the prefix", (app) => app.use("/static", passThrough, answer)],
    ["a body parser away from the guards", (app) => app.use("/static", express.json(), answer)],
    ["a router of another Express version", (app) => app.use("/static", foreignRouter())],
  ])("lets /static/* cover %s", (_case, declare) => {
    expect(refusal(declare, ["/static/*"])).toBe("");
  });

  it("does not cover the same path inside a nested router", () => {
    const message = refusal((app) => app.use(routerWith((router) => router.use("/static", answer))), ["/static/*"]);
    expect(found(message, NOT_GUARDED)).toEqual(["use /static (answer) in a nested router"]);
    expect(found(message, UNUSED)).toEqual(['"/static/*"']);
  });
});

describe("mounts outside guards", () => {
  it.each<[string, Setup, string]>([
    ["middleware with a path", (app) => app.use("/a", passThrough), "(passThrough)"],
    ["static files without a path", (app) => app.use(express.static(".")), "use / (serveStatic)"],
    ["a sub-app without a path", (app) => app.use(express()), "use / (sub-app)"],
    ["a sub-app with a path", (app) => app.use("/admin", express()), "(sub-app)"],
    ["a sub-app on a router", (app) => app.use(routerWith((router) => router.use(express()))), "use / (sub-app) in a nested router"],
    [
      "static files on a router",
      (app) => app.use(routerWith((router) => router.use(express.static(".")))),
      "use / (serveStatic) in a nested router",
    ],
    [
      "middleware of a router with a path",
      (app) => app.use("/a", routerWith((router) => router.use(passThrough))),
      "(passThrough) in a nested router",
    ],
    [
      "middleware two routers below a path",
      (app) => app.use("/a", routerWith((router) => router.use(routerWith((inner) => inner.use(passThrough))))),
      "(passThrough) in a nested router",
    ],
    ["a wrapped sub-app", (app) => app.use(shim(express() as RequestHandler)), "use / (sub-app)"],
    ["a wrapped router", (app) => app.use(shim(routerWith((router) => router.get("/b", answer)))), "GET /b in a nested router"],
    ["a wrapper of unmarked middleware", (app) => app.use("/a", shim(passThrough)), "(wrapper)"],
    ["a router of another Express version", (app) => app.use(foreignRouter()), "use / (router of another Express version)"],
    [
      "an app of another framework that keeps a stack",
      (app) => app.use(Object.assign((() => undefined) as RequestHandler, { stack: [{ route: "/a", handle: answer }] })),
      "use / (sub-app)",
    ],
  ])("refuses %s", (_case, declare, expected) => {
    const offenders = found(refusal(declare), NOT_GUARDED);
    expect(offenders).toHaveLength(1);
    expect(offenders[0]).toContain(expected);
  });

  it.each<[string, Setup]>([
    ["middleware without a path", (app) => app.use(passThrough)],
    ["middleware of a router without a path", (app) => app.use(routerWith((router) => router.use(passThrough)))],
    ["error handlers", (app) => app.use(onError).use("/a", onError)],
    ["marked middleware with a path", (app, mark) => app.use("/accounts", mark(passThrough))],
    ["marked static files", (app, mark) => app.use(mark(express.static(".")))],
    ["a marked router", (app, mark) => app.use("/a", mark(routerWith((router) => router.get("/b", answer))))],
    ["a router of marked handlers", (app, mark) => app.use("/a", routerWith((router) => router.get("/b", mark(answer))))],
    [
      "a marked router without a path",
      (app, mark) =>
        app.use(mark(routerWith((router) => router.param("id", answer).get("/b/:id", answer).use("/c", passThrough)))),
    ],
    ["marked middleware in wrappers", (app, mark) => app.use("/accounts", shim(shim(mark(passThrough))))],
    ["a marked route handler in a wrapper", (app, mark) => app.get("/a", shim(mark(answer)))],
    ["a marked param callback in a wrapper", (app, mark) => app.param("id", shim(mark(answer)))],
    ["a marked router of another Express version", (app, mark) => app.use(mark(foreignRouter()))],
    ["a router mounted in itself", (app) => app.use(routerWith((router) => router.use(router)))],
  ])("accepts %s", (_case, declare) => {
    expect(refusal(declare)).toBe("");
  });

  it.each<[string, () => RequestHandler, string]>([
    ["a router", () => express.Router(), "answering"],
    ["a router of marked handlers", () => routerWith((router) => router.use(onError)), "answering"],
    ["a router of another Express version", foreignRouter, "answering"],
    ["a sub-app", () => express() as RequestHandler, "sub-app"],
  ])("refuses a function that answers by itself and has %s as its original", (_case, original, kind) => {
    for (const path of ["/x", "/accounts"]) {
      const answering: RequestHandler = (_req, res) => res.end(UNGUARDED_BODY);
      Object.defineProperty(answering, "__original", { value: original() });
      const offenders = found(refusal((app) => app.use(path, answering)), NOT_GUARDED);
      expect(offenders).toContain(`use ${hasRawPath ? path : "(unknown path)"} (${kind})`);
    }
  });

  it("accepts the wrapper of a router that has the properties of the router", () => {
    const router = routerWith((inner) => inner.use(onError));
    const wrapper = Object.setPrototypeOf(shim(router), router) as RequestHandler;
    expect(refusal((app) => app.use("/accounts", wrapper))).toBe("");
  });

  it("names the mount path when the router exposes it", () => {
    const message = refusal((app) => app.use("/admin", routerWith((router) => router.get("/users", answer))));
    expect(found(message, NOT_GUARDED)).toEqual([
      `GET ${hasRawPath ? "/admin" : "(unknown path)"}/users in a nested router`,
    ]);
  });

  it("finds a route three routers deep", () => {
    const deep = routerWith((router) => router.all("/c", answer));
    const middle = routerWith((router) => router.use("/b", deep));
    const message = refusal((app) => app.use(routerWith((router) => router.use(middle))));
    expect(found(message, NOT_GUARDED)).toEqual([`ALL ${hasRawPath ? "/b" : "(unknown path)"}/c in a nested router`]);
  });

  it("does not search nested routers for a listed route", () => {
    const message = refusal((app) => app.use(routerWith((router) => router.get("/health", answer))), ["GET /health"]);
    expect(found(message, NOT_GUARDED)).toEqual(["GET /health in a nested router"]);
    expect(found(message, UNUSED)).toEqual(['"GET /health"']);
  });
});

describe("allowUnguarded and the guards", () => {
  it.runIf(hasRawPath).each<[string, Setup]>([
    ["/accounts/*", (app) => app.use("/accounts", answer)],
    ["/Accounts/*", (app) => app.use("/Accounts", answer)],
  ])("refuses %s, which hides a guarded route", (entry, declare) => {
    expect(found(refusal(declare, [entry]), COVERS)).toContain(`"${entry}" covers GET /accounts/:id`);
  });

  it.each<[string, Setup]>([
    ["GET /accounts/:name", (app) => app.get("/accounts/:name", answer)],
    ["GET /:section/me", (app) => app.get("/:section/me", answer)],
    ["HEAD /accounts/:id", (app) => app.head("/accounts/:id", answer)],
  ])("refuses %s, which hides a guarded route", (entry, declare) => {
    expect(found(refusal(declare, [entry]), COVERS)).toContain(`"${entry}" covers GET /accounts/:id`);
  });

  it.each<[string, Setup]>([
    ["GET /accounts/me", (app) => app.get("/accounts/me", answer)],
    ["PUT /accounts/:id", (app) => app.put("/accounts/:id", answer)],
  ])("accepts %s, which leaves every guarded route reachable", (entry, declare) => {
    expect(refusal(declare, [entry])).toBe("");
  });

  it.runIf(hasRawPath).each(["/accounts/export", "/accounts/a/b"])("accepts %s/*, which leaves every guarded route reachable", (path) => {
    expect(refusal((app) => app.use(path, answer), [`${path}/*`])).toBe("");
  });

  it("refuses an entry that matches nothing", () => {
    expect(found(refusal(() => undefined, ["GET /helth", "/static/*"]), UNUSED)).toEqual(['"GET /helth"', '"/static/*"']);
  });
});

describe("egide.unguarded", () => {
  it("returns the function and marks no other", () => {
    const { egide } = setup();
    const files = express.static("a");
    expect(egide.unguarded(files)).toBe(files);
    expect(Reflect.ownKeys(files)).toEqual(Reflect.ownKeys(express.static("a")));
    expect(() => {
      egide.install(express().use("/b", express.static("b")));
    }).toThrow("(serveStatic)");
  });

  it("stops at a wrapper that points to itself", () => {
    const wrapper: RequestHandler = (_req, res) => res.end();
    Object.defineProperty(wrapper, "__original", { value: wrapper });
    expect(found(refusal((app) => app.get("/a", wrapper)), NOT_GUARDED)).toEqual(["GET /a"]);
  });

  it("marks for one instance only", () => {
    const handler: RequestHandler = (_req, res) => res.end();
    setup().egide.unguarded(handler);
    expect(() => {
      setup().egide.install(express().get("/a", handler));
    }).toThrow("GET /a");
  });

  it("does not follow the function into a wrapper", () => {
    const message = refusal((app, mark) => app.get("/a", mark(answer).bind(undefined)));
    expect(found(message, NOT_GUARDED)).toEqual(["GET /a"]);
  });

  it("refuses a sub-app and anything that is not a function", () => {
    const { egide } = setup();
    expect(() => egide.unguarded(express())).toThrow(
      'egide: unguarded() cannot mark a sub-app, list its path in allowUnguarded, such as "/admin/*"',
    );
    expect(() => egide.unguarded([answer] as unknown as RequestHandler)).toThrow(
      "egide: unguarded() takes one function, mark each function of the list",
    );
    expect(() => egide.unguarded("/admin" as unknown as RequestHandler)).toThrow("egide: unguarded() expects a function");
  });

  it("is refused after install()", () => {
    const { egide } = setup();
    egide.install(express());
    expect(() => egide.unguarded(answer)).toThrow("egide: unguarded() called after install()");
  });
});

describe("body parsers", () => {
  it.each([
    ["jsonParser", express.json()],
    ["urlencodedParser", express.urlencoded()],
    ["rawParser", express.raw()],
    ["textParser", express.text()],
  ])("refuses %s in front of the guards, marked or not", (name, parser) => {
    const line = [`use / (${name})`];
    expect(found(refusal((app) => app.use(parser)), BODY_PARSER)).toEqual(line);
    expect(found(refusal((app, mark) => app.use(mark(parser))), BODY_PARSER)).toEqual(line);
    expect(refusal((app) => app.use(parser))).toContain("Egide parses JSON bodies itself");
  });

  it.each<[string, Setup]>([
    ["on a guard prefix", (app, mark) => app.use("/accounts", mark(express.json()))],
    ["in a router", (app) => app.use(routerWith((router) => router.use(express.json())))],
    ["in a marked router", (app, mark) => app.use("/accounts", mark(routerWith((router) => router.use(express.json()))))],
    ["in a wide route", (app, mark) => app.all("/{*all}", mark(express.json()))],
    [
      "at the end of a guarded path, in a router with the start of it",
      (app, mark) => app.use("/accounts", mark(routerWith((router) => router.use("/import", express.json())))),
    ],
    ["in all() of a nested router", (app, mark) => app.use(routerWith((router) => router.all("/accounts", mark(express.json()))))],
  ])("refuses one %s", (_case, declare) => {
    expect(found(refusal(declare), BODY_PARSER)).not.toEqual([]);
  });

  it.runIf(hasRawPath)("accepts one in an allowed router that only takes one value of a guarded parameter", () => {
    const uploads = routerWith((router) => router.post("/", express.json(), answer));
    expect(refusal((app) => app.use("/orders/import", uploads), ["/orders/import/*"])).toBe("");
  });

  it.each(["get", "post"] as const)("refuses one on %s when both methods of the path are guarded", (method) => {
    const { egide } = setup();
    const guard = egide.guard({ prefix: "/items" });
    guard.get("/", { who: "public" }, () => "guarded");
    guard.post("/", { who: "public" }, () => "guarded");
    const app = express();
    app[method]("/items", egide.unguarded(express.json()));
    expect(() => {
      egide.install(app);
    }).toThrow(`${BODY_PARSER}:\n  ${method.toUpperCase()} /items (jsonParser)`);
  });

  it.each<[string, Setup, string[]]>([
    ["in an allowed route", (app) => app.post("/webhook", express.raw(), answer), ["POST /webhook"]],
    ["on another method of a guarded path", (app, mark) => app.put("/accounts", mark(express.json())), []],
    ["in a marked router of its own", (app, mark) => app.use("/hooks", mark(routerWith((router) => router.use(express.json())))), []],
    ["below a guarded path that has no such route", (app, mark) => app.use("/accounts/a/b", mark(express.json())), []],
  ])("accepts one %s", (_case, declare, allowUnguarded) => {
    expect(refusal(declare, allowUnguarded)).toBe("");
  });

  it("accepts one on an app without guarded routes", () => {
    const { egide } = setup();
    expect(() => {
      egide.install(express().use(express.json()));
    }).not.toThrow();
  });
});

describe("a refused install()", () => {
  it("lists everything in one error", () => {
    const message = refusal(
      (app) => {
        app.use(express.json());
        app.get("/debug", answer).post("/debug", answer);
      },
      ["GET /helth"],
    );
    expect(message).toBe(`egide: install() refused the app
not guarded:
  GET /debug
  POST /debug
  Declare routes with egide.guard(). Middleware that passes requests on to guarded routes, such as cors(), needs egide.unguarded(). Otherwise list what is declared on the app itself in allowUnguarded, as "GET /health" or "/static/*", or pass the handler through egide.unguarded(). A sub-app can only be listed, so it needs a path of its own.
body parser in front of guarded routes:
  use / (jsonParser)
  Egide parses JSON bodies itself. Remove the parser, or add it to the routes that need it.
allowUnguarded entry that matches nothing on the app:
  "GET /helth"
  Fix or remove it. The method and path must be written as they are on the app, and nested routers are not searched.`);
  });

  it("leaves the app and the instance unchanged, so it can be called again", async () => {
    const { egide } = setup();
    const app = express().get("/debug", answer);
    const { handle } = app as unknown as { handle: unknown };
    expect(() => {
      egide.install(app);
    }).toThrow("GET /debug");

    expect(app.router.stack).toHaveLength(1);
    expect((app as unknown as { handle: unknown }).handle).toBe(handle);
    egide.unguarded(answer);
    egide.guard().get("/a", { who: "public" }, () => "guarded");
    const { url } = await start(egide, app);
    expect((await fetch(`${url}/a`)).status).toBe(200);
    expect(await (await fetch(`${url}/debug`)).text()).toBe(UNGUARDED_BODY);
  });

  it.each<[string, (app: Express) => void]>([
    ["no stack", (app) => Object.assign(app.router, { stack: undefined })],
    ["no params", (app) => Object.assign(app.router, { params: undefined })],
    ["other params", (app) => Object.assign(app.router, { params: { id: answer } })],
    ["no match() on a layer", (app) => Object.assign(app.router.stack[0] as object, { match: undefined })],
    ["no slash on a layer", (app) => Object.assign(app.router.stack[0] as object, { slash: undefined })],
    ["no route on a layer", (app) => Reflect.deleteProperty(app.router.stack[0] as object, "route")],
    ["another route", (app) => Object.assign(app.router.stack[0] as object, { route: { path: "/a" } })],
    ["another handler", (app) => Object.assign(app.router.stack[0] as object, { route: { path: "/a", stack: [{}] } })],
    ["no handle() on the app", (app) => Object.assign(app, { handle: undefined })],
  ])("names the versions when it finds %s", (_case, change) => {
    const app = express().use(passThrough);
    change(app);
    expect(() => {
      setup().egide.install(app);
    }).toThrow(/^egide: .*this version of Express is not supported \(express 5\.\d+\.\d+, router 2\.\d+\.\d+\)/);
  });
});

describe("the check on the first request", () => {
  const late = (route: string): LogEvent => ({
    type: "egide.unguarded_route",
    at: expect.any(String) as string,
    route: `${route} (added after install())`,
  });

  async function statuses(url: string, ...paths: string[]): Promise<number[]> {
    const results = [];
    for (const path of paths) {
      results.push((await fetch(url + path)).status);
    }
    return results;
  }

  it("blocks every request when a router mounted before install() got a route after it", async () => {
    const { egide, events } = setup();
    egide.guard().get("/a", { who: "public" }, () => "guarded");
    const router = express.Router();
    const app = express().use(router);
    egide.install(app);
    router.get("/late", answer);
    const { url } = await listen(app);

    const response = await fetch(`${url}/late`);

    expect(response.status).toBe(500);
    expect(await response.text()).toBe('{"error":"internal"}');
    expect(await statuses(url, "/a", "/late")).toEqual([500, 500]);
    expect(events).toEqual(Array<LogEvent>(3).fill(late("GET /late in a nested router")));
  });

  it.each<[string, (app: Express) => void, string]>([
    ["a route added to the app", (app) => app.get("/late", answer), "GET /late"],
    [
      "a layer moved to the front",
      (app) => {
        app.get("/late", answer);
        app.router.stack.unshift(...app.router.stack.splice(-1));
      },
      "GET /late",
    ],
    [
      "a route added to a guard router",
      (app) => {
        const guardLayer = app.router.stack.find(({ name }) => name === "router");
        (guardLayer?.handle as unknown as Router).get("/late", answer);
      },
      "GET /late in a nested router",
    ],
    ["a body parser", (app) => app.use(express.json()), "use / (jsonParser)"],
  ])("blocks %s", async (_case, change, route) => {
    const { egide, events } = setup();
    egide.guard().get("/a", { who: "public" }, () => "guarded");
    const app = express();
    egide.install(app);
    change(app);
    const { url } = await listen(app);

    expect(await statuses(url, "/late", "/a")).toEqual([500, 500]);
    expect(events).toEqual([late(route), late(route)]);
  });

  it("blocks every request when the router can no longer be read", async () => {
    const { egide, events } = setup();
    const app = express();
    egide.install(app);
    Object.assign(app.router.stack[0] as object, { slash: undefined });
    const { url } = await listen(app);

    expect(await statuses(url, "/a", "/a")).toEqual([500, 500]);
    const message = expect.stringContaining("egide: cannot read the router of the app") as string;
    expect(events).toMatchObject(Array(2).fill({ type: "app.error", error: { message } }));
  });

  it("runs for an app mounted in another one", async () => {
    const { egide } = setup();
    const router = express.Router();
    const app = express().use(router);
    egide.install(app);
    router.get("/late", answer);
    const { url } = await listen(express().use("/api", app));

    expect((await fetch(`${url}/api/late`)).status).toBe(500);
  });

  it("accepts guard layers whose functions were replaced by a monitoring tool", async () => {
    const { egide, events } = setup();
    egide.guard({ prefix: "/accounts" }).get("/:id", withId, () => "guarded");
    const app = express();
    egide.install(app);
    for (const layer of app.router.stack) {
      const original = layer.handle;
      if (original.length === 3) {
        layer.handle = (req, res, next) => original(req, res, next) as unknown;
      }
    }
    const { url } = await listen(app);

    expect(await statuses(url, "/accounts/1")).toEqual([200]);
    expect(events).toEqual([]);
  });

  // The documented limits: if one of these starts to be refused, update the README.
  it("does not see what answers without a path, outside the app, or after the first request", async () => {
    const { egide } = setup();
    const router = express.Router();
    const app = express().use(router);
    app.use((req, res, next) => {
      if (req.path === "/hidden") {
        answer(req, res, next);
      } else {
        next();
      }
    });
    egide.install(app);
    const server = createServer((req, res) => {
      if (req.url === "/outside") {
        res.end(UNGUARDED_BODY);
      } else {
        app(req, res);
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closeAfterTest(server);
    const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;

    expect(await statuses(url, "/hidden", "/outside", "/late")).toEqual([200, 200, 404]);
    router.get("/late", answer);
    expect(await statuses(url, "/late")).toEqual([200]);
  });
});
