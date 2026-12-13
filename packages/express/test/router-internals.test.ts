// Canary for the Express 5 / router 2 internals the F09 startup scan relies on.
// router keeps these structures private, so a minor release can change them:
// when this file fails, update docs/internals.md and the scan together.
import { request, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import express, { type Express, type RequestHandler } from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

interface RouteLayer {
  method: string | undefined;
  name: string;
  handle: unknown;
}

interface Route {
  path: unknown;
  stack: RouteLayer[];
  methods: Record<string, boolean | undefined>;
}

interface Layer {
  name: string;
  handle: unknown;
  route: Route | undefined;
  rawPath?: unknown;
  path?: unknown;
  keys?: unknown;
  slash: unknown;
  match(path: string): unknown;
}

interface RouterInternals {
  stack: Layer[];
  params: Record<string, unknown>;
  listRoutes?: () => { path: unknown; methods: string[] | undefined; router: unknown }[];
}

interface RawResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

const requireFromHere = createRequire(import.meta.url);
const requireFromExpress = createRequire(requireFromHere.resolve("express"));
const expressVersion = (requireFromHere("express/package.json") as { version: string }).version;
const routerVersion = (requireFromExpress("router/package.json") as { version: string }).version;
const [routerMajor = 0, routerMinor = 0] = routerVersion.split(".").map(Number);
// router 2.3 keeps the mount path on the layer and made layer.match() side-effect free.
const routerHasRawPath = routerMajor > 2 || (routerMajor === 2 && routerMinor >= 3);

function routerOf(target: unknown): RouterInternals {
  return (target as { router: RouterInternals }).router;
}

function stackOf(target: unknown): Layer[] {
  return (target as RouterInternals).stack;
}

function layerAt(stack: Layer[], index: number): Layer {
  const layer = stack[index];
  if (layer === undefined) {
    throw new Error(`no layer at index ${String(index)}`);
  }
  return layer;
}

function routeOf(layer: Layer): Route {
  if (layer.route === undefined) {
    throw new Error(`layer ${layer.name} has no route`);
  }
  return layer.route;
}

const noop: RequestHandler = (_req, res) => {
  res.end();
};

async function listen(app: Express): Promise<{ server: Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, "127.0.0.1", (error?: Error) => {
      if (error) reject(error);
      else resolve({ server, port: (server.address() as AddressInfo).port });
    });
  });
}

async function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

async function send(port: number, method: string, path: string): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method, path }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        body += chunk;
      });
      res.on("end", () => {
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body });
      });
    });
    req.on("error", reject);
    req.end();
  });
}

describe(`router internals (express ${expressVersion}, router ${routerVersion})`, () => {
  it("runs against router 2.x", () => {
    expect(routerMajor).toBe(2);
  });

  describe("app router", () => {
    it("creates app.router lazily, returns the same instance and starts with an empty stack", () => {
      const app = express();
      expect(routerOf(app)).toBe(routerOf(app));
      expect(Array.isArray(routerOf(app).stack)).toBe(true);
      expect(routerOf(app).stack).toHaveLength(0);
    });

    it("has no app._router at runtime", () => {
      expect("_router" in express()).toBe(false);
    });
  });

  describe("route layers", () => {
    it("adds one layer per app.VERB call with route.path and per-handler method", () => {
      const app = express();
      const first: RequestHandler = (_req, _res, next) => {
        next();
      };
      const second: RequestHandler = noop;
      app.get("/accounts/:id", first, second);

      const layer = layerAt(routerOf(app).stack, 0);
      const route = routeOf(layer);
      expect(routerOf(app).stack).toHaveLength(1);
      expect(route.path).toBe("/accounts/:id");
      expect(route.stack.map((entry) => entry.method)).toEqual(["get", "get"]);
      expect(route.stack[0]?.handle).toBe(first);
      expect(route.stack[1]?.handle).toBe(second);
      expect(route.methods).toEqual(expect.objectContaining({ get: true }));
    });

    it("keeps every method of app.route() on a single layer", () => {
      const app = express();
      app.route("/items").get(noop).post(noop).delete(noop);

      const route = routeOf(layerAt(routerOf(app).stack, 0));
      expect(route.stack.map((entry) => entry.method)).toEqual(["get", "post", "delete"]);
    });

    it("keeps array and RegExp paths as given on route.path", () => {
      const app = express();
      const pattern = /^\/re\/(\d+)$/;
      app.get(["/a", "/b"], noop);
      app.get(pattern, noop);

      const stack = routerOf(app).stack;
      expect(routeOf(layerAt(stack, 0)).path).toEqual(["/a", "/b"]);
      expect(routeOf(layerAt(stack, 1)).path).toBe(pattern);
    });

    it("expands app.all() into one route entry per HTTP method", () => {
      const app = express();
      app.all("/any", noop);

      const route = routeOf(layerAt(routerOf(app).stack, 0));
      const methods = route.stack.map((entry) => entry.method);
      expect(methods).toEqual(expect.arrayContaining(["get", "post", "put", "patch", "delete", "options", "head"]));
      expect(methods).not.toContain(undefined);
      expect(route.methods._all).toBeUndefined();
    });

    it("marks router.all() entries with an undefined method and route.methods._all", () => {
      const router = express.Router();
      router.all("/any", noop);

      const route = routeOf(layerAt(stackOf(router), 0));
      expect(route.stack.map((entry) => entry.method)).toEqual([undefined]);
      expect(route.methods._all).toBe(true);
    });
  });

  describe("middleware, nested routers and sub-apps", () => {
    it("exposes a nested router as layer.handle with its own stack", () => {
      const app = express();
      const router = express.Router();
      router.get("/:id", noop);
      app.use("/api", router);

      const layer = layerAt(routerOf(app).stack, 0);
      expect(layer.route).toBeUndefined();
      expect(layer.handle).toBe(router);
      expect(layer.name).toBe("router");
      expect(routeOf(layerAt(stackOf(layer.handle), 0)).path).toBe("/:id");
    });

    it("keeps the use() mount path only as layer.rawPath (router >= 2.3)", () => {
      const app = express();
      app.use("/api", express.Router());

      const layer = layerAt(routerOf(app).stack, 0);
      const ownValues = Object.values(layer).filter((value) => typeof value !== "function");
      if (routerHasRawPath) {
        expect(layer.rawPath).toBe("/api");
      } else {
        expect(layer.rawPath).toBeUndefined();
        expect(ownValues).not.toContain("/api");
      }
    });

    it("matches a mounted layer by path prefix through layer.match()", () => {
      const app = express();
      app.use("/api", express.Router());

      const layer = layerAt(routerOf(app).stack, 0);
      expect(layer.match("/api/accounts/1")).toBeTruthy();
      expect(layer.match("/other")).toBe(false);
      if (routerHasRawPath) {
        expect(layer.match("/api/x")).toEqual(expect.objectContaining({ path: "/api", pattern: "/api" }));
      } else {
        expect(layer.match("/api/x")).toBe(true);
      }
    });

    it("wraps a sub-app in an anonymous mounted_app closure that hides its router", () => {
      const app = express();
      const admin = express();
      admin.get("/users", noop);
      app.use("/admin", admin);

      const layer = layerAt(routerOf(app).stack, 0);
      expect(layer.name).toBe("mounted_app");
      expect(layer.route).toBeUndefined();
      expect(layer.handle).not.toBe(admin);
      expect((layer.handle as { stack?: unknown }).stack).toBeUndefined();
      expect(admin.mountpath).toBe("/admin");
      expect((admin as unknown as { parent: unknown }).parent).toBe(app);
    });

    it("names the express.static() middleware serveStatic", () => {
      const app = express();
      app.use(express.static(import.meta.dirname));

      expect(layerAt(routerOf(app).stack, 0).name).toBe("serveStatic");
    });

    it("has no layer.regexp", () => {
      const app = express();
      app.get("/x", noop);
      app.use("/y", express.Router());

      for (const layer of routerOf(app).stack) {
        expect("regexp" in layer).toBe(false);
      }
    });
  });

  describe("what the startup scan reads", () => {
    it('sets layer.slash only for use() without a path or with exactly "/"', () => {
      const app = express();
      app.use(noop).use("/", noop);
      app.use(["/"], noop).use("", noop).use("/{*all}", noop).use(/^/, noop).use("/api", noop);
      app.get("/", noop);

      expect(routerOf(app).stack.map((layer) => layer.slash)).toEqual([true, true, false, false, false, false, false, false]);
    });

    it("sets layer.route to undefined on a use() layer instead of leaving it out", () => {
      const app = express().use(noop);
      expect("route" in layerAt(routerOf(app).stack, 0)).toBe(true);
    });

    it("keeps param callbacks by name in router.params", () => {
      const app = express().param("id", noop);
      const router = express.Router().param("id", noop);

      expect(routerOf(app).params).toEqual({ id: [noop] });
      expect((router as unknown as RouterInternals).params).toEqual({ id: [noop] });
      expect(routerOf(express()).params).toEqual({});
    });

    it("names the body parsers, and keeps their names on a route", () => {
      const app = express();
      app.use(express.json(), express.urlencoded(), express.raw(), express.text());
      app.post("/a", express.json());

      const [json, urlencoded, raw, text, route] = routerOf(app).stack;
      const names = [json, urlencoded, raw, text].map((layer) => layer?.name);
      expect(names).toEqual(["jsonParser", "urlencodedParser", "rawParser", "textParser"]);
      expect(route?.route?.stack[0]?.name).toBe("jsonParser");
    });

    it("mounts a sub-app as it is when use() is called on a router", () => {
      const admin = express();
      const router = express.Router().use(admin);

      expect(layerAt(stackOf(router), 0).handle).toBe(admin);
    });

    it("does not call a handler of four or more parameters, but runs param callbacks in front of it", async () => {
      const called: string[] = [];
      const app = express();
      app.param("id", (_req, _res, next) => {
        called.push("param");
        next();
      });
      const record = (_error: unknown, _req: unknown, _res: unknown, next: () => void): void => {
        called.push("handler");
        next();
      };
      app.use("/:id", record);
      app.get("/:id", record as unknown as RequestHandler);
      const { server, port } = await listen(app);

      const { status } = await send(port, "GET", "/a");
      await close(server);

      expect(status).toBe(404);
      expect(called).toEqual(["param"]);
    });

    it("reads app.handle on each request, from a server and from a parent app", async () => {
      const app = express();
      const parent = express().use("/api", app);
      const direct = await listen(app);
      const mounted = await listen(parent);
      Object.assign(app, { handle: noop });

      const responses = await Promise.all([send(direct.port, "GET", "/"), send(mounted.port, "GET", "/api")]);
      await Promise.all([close(direct.server), close(mounted.server)]);

      expect(responses.map(({ status }) => status)).toEqual([200, 200]);
    });
  });

  describe("layer.match() as used by the startup scan", () => {
    it("anchors a route layer at the end of the path", () => {
      const app = express();
      app.get("/health", noop);

      const layer = layerAt(routerOf(app).stack, 0);
      expect(layer.match("/health")).toBeTruthy();
      expect(layer.match("/health/")).toBeTruthy();
      expect(layer.match("/health/x")).toBe(false);
      expect(layer.match("/healthz")).toBe(false);
    });

    it("matches a sample path against a parameter segment", () => {
      const app = express();
      app.get("/accounts/:id", noop);

      const layer = layerAt(routerOf(app).stack, 0);
      expect(layer.match("/accounts/42")).toBeTruthy();
      expect(layer.match("/accounts")).toBe(false);
      expect(layer.match("/accounts/42/history")).toBe(false);
    });

    it("ignores the HTTP method, which only route.methods records", () => {
      const app = express();
      app.post("/transfers", noop);

      const layer = layerAt(routerOf(app).stack, 0);
      expect(layer.match.length).toBe(1);
      expect(layer.match("/transfers")).toBeTruthy();
      expect(routeOf(layer).methods).toEqual({ post: true });
    });

    it("exposes the matched prefix of a use() layer", () => {
      const app = express();
      app.use("/api", express.Router());

      const layer = layerAt(routerOf(app).stack, 0);
      const result = layer.match("/api/accounts/1");
      if (routerHasRawPath) {
        expect(result).toEqual(expect.objectContaining({ path: "/api" }));
        expect("path" in layer).toBe(false);
      } else {
        expect(result).toBe(true);
        expect(layer.path).toBe("/api");
      }
    });

    it("matches a sub-app mount prefix on the mounted_app layer", () => {
      const app = express();
      app.use("/admin", express());

      const layer = layerAt(routerOf(app).stack, 0);
      expect(layer.name).toBe("mounted_app");
      expect(layer.match("/admin/x")).toBeTruthy();
      expect(layer.match("/admin")).toBeTruthy();
      expect(layer.match("/administrator")).toBe(false);
    });

    it("keeps layer.keys only before router 2.3", () => {
      const app = express();
      app.get("/accounts/:id", noop);
      app.use("/api", express.Router());

      for (const layer of routerOf(app).stack) {
        expect("keys" in layer).toBe(!routerHasRawPath);
      }
    });
  });

  describe("router.listRoutes()", () => {
    it.runIf(routerHasRawPath)("lists routes and mounted routers but not middleware or sub-apps", () => {
      const app = express();
      const router = express.Router();
      app.get("/top", noop);
      app.use("/api", router);
      app.use("/admin", express());
      app.use(express.static(import.meta.dirname));

      const listed = routerOf(app).listRoutes?.() ?? [];
      expect(listed).toEqual([
        { path: "/top", methods: ["GET", "HEAD"], router: undefined },
        { path: "/api", methods: undefined, router },
      ]);
    });

    it.skipIf(routerHasRawPath)("does not exist before router 2.3", () => {
      expect(routerOf(express()).listRoutes).toBeUndefined();
    });
  });

  describe("automatic OPTIONS and HEAD", () => {
    let calls = 0;
    const getItems: RequestHandler = (_req, res) => {
      calls += 1;
      res.json({ items: [] });
    };
    const catchAll: RequestHandler = (_req, res) => {
      res.status(404).json({ error: "not_found" });
    };
    let plain: { server: Server; port: number };
    let guarded: { server: Server; port: number };

    beforeAll(async () => {
      const plainApp = express();
      plainApp.get("/items", getItems);
      plain = await listen(plainApp);

      const guardedApp = express();
      const nested = express.Router();
      nested.get("/items", getItems);
      guardedApp.get("/items", getItems);
      guardedApp.use("/api", nested);
      guardedApp.use(catchAll);
      guarded = await listen(guardedApp);
    });

    afterAll(async () => {
      await Promise.all([close(plain.server), close(guarded.server)]);
    });

    it("answers OPTIONS with 200 and an Allow header when nothing else responds", async () => {
      const response = await send(plain.port, "OPTIONS", "/items");
      expect(response.status).toBe(200);
      expect(response.headers.allow).toBe("GET, HEAD");
      expect(response.body).toBe("GET, HEAD");
    });

    it("lets a terminal catch-all answer OPTIONS for routes on the app router", async () => {
      const response = await send(guarded.port, "OPTIONS", "/items");
      expect(response.status).toBe(404);
      expect(response.headers.allow).toBeUndefined();
      expect(response.body).toBe('{"error":"not_found"}');
    });

    it("still auto-answers OPTIONS inside a mounted router before the catch-all runs", async () => {
      const response = await send(guarded.port, "OPTIONS", "/api/items");
      expect(response.status).toBe(200);
      expect(response.headers.allow).toBe("GET, HEAD");
    });

    it("runs the GET handler for HEAD and drops the body", async () => {
      const before = calls;
      const head = await send(guarded.port, "HEAD", "/items");
      const get = await send(guarded.port, "GET", "/items");
      expect(calls - before).toBe(2);
      expect(head.status).toBe(200);
      expect(head.body).toBe("");
      expect(head.headers["content-length"]).toBe(get.headers["content-length"]);
    });

    it("sends the catch-all 404 for HEAD on an unknown path, without a body", async () => {
      const head = await send(guarded.port, "HEAD", "/unknown");
      const get = await send(guarded.port, "GET", "/unknown");
      expect(head.status).toBe(404);
      expect(head.body).toBe("");
      expect(head.headers["content-length"]).toBe(get.headers["content-length"]);
    });
  });
});
