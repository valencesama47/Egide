import { MemoryStore } from "@egide-js/core";
import express, { type Application } from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createEgide, type EgideOptions, type GuardOptions } from "../src/index.js";
import { clientErrors } from "./fixtures/readme-client-errors.js";
import { HASH_KEY, setup, start, type User } from "./helpers.js";

const publicRoute = { who: "public" } as const;
const ok = (): string => "ok";
const withParam = (name: string): { input: { params: z.ZodObject }; who: "public" } => ({
  input: { params: z.strictObject({ [name]: z.string() }) },
  who: "public",
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createEgide", () => {
  const options: EgideOptions<User> = {
    mode: "enforce",
    store: new MemoryStore(),
    hashKey: HASH_KEY,
    trustProxy: false,
    identify: () => null,
  };

  it("checks the options", () => {
    expect(() => createEgide(undefined as unknown as EgideOptions<User>)).toThrow("egide: options must be an object");
    expect(() => createEgide({ ...options, hashKey: "short" })).toThrow("egide: hashKey must be");
    const misspelled = { ...options, ipLimits: { max: 300, per: "1m" } };
    expect(() => createEgide(misspelled)).toThrow('egide: unknown option "ipLimits"');
  });

  it("requires identify", () => {
    const withoutIdentify = { ...options, identify: undefined } as unknown as EgideOptions<User>;
    expect(() => createEgide(withoutIdentify)).toThrow("egide: identify must be a function");
  });
});

describe("guard", () => {
  it.each(["get", "post", "put", "patch", "delete"] as const)("declares %s routes", async (method) => {
    const { egide } = setup();
    egide.guard({ prefix: "/api" })[method]("/a", publicRoute, () => method);
    const { url } = await start(egide);

    const response = await fetch(`${url}/api/a`, { method: method.toUpperCase() });

    expect(await response.json()).toBe(method);
  });

  it("refuses a route without who", () => {
    const { egide } = setup();
    expect(() => {
      egide.guard().get("/a", {} as typeof publicRoute, ok);
    }).toThrow("egide: GET /a: who is required");
  });

  it("refuses a parameter name used in both the prefix and the path", () => {
    const { egide } = setup();
    const guard = egide.guard({ prefix: "/tenants/:id" });
    expect(() => {
      guard.get("/accounts/:id", withParam("id"), ok);
    }).toThrow("egide: GET /tenants/:id/accounts/:id: a path parameter name appears twice");
  });

  it("refuses an unsupported path or prefix", () => {
    const { egide } = setup();
    expect(() => {
      egide.guard().get("/files/*path", publicRoute, ok);
    }).toThrow('egide: GET path "/files/*path": segment "*path" is not supported');
    expect(() => egide.guard({ prefix: "/a{/b}" })).toThrow('egide: guard prefix "/a{/b}": segment "a{" is not supported');
  });

  it.each([
    [null, "egide: guard options must be an object"],
    ["/accounts", "egide: guard options must be an object"],
    [{ prefx: "/accounts" }, 'egide: unknown guard option "prefx", expected prefix'],
  ])("refuses the options %j", (options, message) => {
    const { egide } = setup();
    expect(() => egide.guard(options as GuardOptions)).toThrow(message);
  });

  it("refuses a route declared twice, across guards too", () => {
    const { egide } = setup();
    egide.guard({ prefix: "/accounts" }).get("/all", publicRoute, ok);
    expect(() => {
      egide.guard().get("/accounts/all", publicRoute, ok);
    }).toThrow("egide: GET /accounts/all is declared twice");
  });

  it.each([
    ["parameter name", "/accounts/:accountId", "accountId"],
    ["case", "/Accounts/:id", "id"],
  ])("refuses a route that differs from another by its %s only", (_case, path, name) => {
    const { egide } = setup();
    const guard = egide.guard();
    guard.get("/accounts/:id", withParam("id"), ok);
    expect(() => {
      guard.get(path, withParam(name), ok);
    }).toThrow(`egide: GET ${path} matches the same requests as GET /accounts/:id`);
  });

  it("refuses a route that differs from another by a trailing slash only", () => {
    const { egide } = setup();
    const guard = egide.guard({ prefix: "/accounts" });
    guard.get("/all", publicRoute, ok);
    expect(() => {
      guard.get("/all/", publicRoute, ok);
    }).toThrow("egide: GET /accounts/all is declared twice");
  });

  it("accepts the same path with another method", () => {
    const { egide } = setup();
    const guard = egide.guard();
    guard.get("/a", publicRoute, ok);
    expect(() => {
      guard.post("/a", publicRoute, ok);
    }).not.toThrow();
  });

  it("does not hold the path of a route that was refused", () => {
    const { egide } = setup();
    const guard = egide.guard();
    expect(() => {
      guard.get("/a", {} as typeof publicRoute, ok);
    }).toThrow();
    expect(() => {
      guard.get("/a", publicRoute, ok);
    }).not.toThrow();
  });

  it("reaches the routes of guards with overlapping prefixes", async () => {
    const { egide } = setup();
    egide.guard().get("/", publicRoute, () => "root");
    egide.guard({ prefix: "/accounts" }).get("/a", publicRoute, () => "first");
    egide.guard({ prefix: "/accounts" }).get("/b", publicRoute, () => "second");
    egide.guard({ prefix: "/accounts/admin" }).get("/", publicRoute, () => "admin");
    const { url } = await start(egide);

    const bodies = [];
    for (const path of ["/", "/accounts/a", "/accounts/b", "/accounts/admin"]) {
      bodies.push(await (await fetch(url + path)).json());
    }

    expect(bodies).toEqual(["root", "first", "second", "admin"]);
  });
});

describe("install", () => {
  it("refuses a second call", () => {
    const { egide } = setup();
    egide.install(express());
    expect(() => {
      egide.install(express());
    }).toThrow("egide: install() called twice");
  });

  it("refuses an app where another instance is installed", () => {
    const app = express();
    setup().egide.install(app);
    const { egide } = setup();
    expect(() => {
      egide.install(app);
    }).toThrow("egide: another instance is already installed on this app");
    expect(() => {
      egide.install(express());
    }).not.toThrow();
  });

  it("refuses guards and routes declared later", () => {
    const { egide } = setup();
    const guard = egide.guard();
    egide.install(express());
    expect(() => egide.guard()).toThrow("egide: guard() called after install()");
    expect(() => {
      guard.get("/a", publicRoute, ok);
    }).toThrow("egide: route declared after install()");
  });

  it.each([[undefined], [null], [{}], [express.Router()]])("refuses %s, which is not an application", (app) => {
    const { egide } = setup();
    expect(() => {
      egide.install(app as unknown as Application);
    }).toThrow("egide: install() expects an Express application");
    expect(() => {
      egide.install(express());
    }).not.toThrow();
  });

  it("serves the allowed routes of the app next to the guards", async () => {
    const { egide } = setup({ allowUnguarded: ["GET /health"] });
    egide.guard().get("/a", publicRoute, ok);
    const app = express();
    app.get("/health", (_req, res) => {
      res.send("up");
    });
    const { url } = await start(egide, app);

    expect(await (await fetch(`${url}/health`)).text()).toBe("up");
    expect((await fetch(`${url}/a`)).status).toBe(200);
    expect((await fetch(`${url}/nowhere`)).status).toBe(404);
  });
});

describe("error handler", () => {
  it.each([
    ["a thrown error", new Error("token abc123")],
    ["an error with a client status", Object.assign(new Error("teapot"), { status: 418 })],
    ["a URIError of the application", new URIError("bad")],
    ["a string", "token abc123"],
  ])("answers 500 and logs %s", async (_case, error) => {
    const { egide, events } = setup();
    const app = express();
    app.use((_req, _res, next) => {
      next(error);
    });
    const { url } = await start(egide, app);

    const response = await fetch(`${url}/a`);

    expect(response.status).toBe(500);
    expect(await response.text()).toBe('{"error":"internal"}');
    expect(events).toEqual([{ type: "app.error", at: expect.any(String) as string, error }]);
  });

  it("does not log a malformed URI", async () => {
    const { egide, events } = setup();
    egide.guard().get("/accounts/:id", withParam("id"), ok);
    const { url } = await start(egide);

    expect((await fetch(`${url}/accounts/%E0`)).status).toBe(404);
    expect(events).toEqual([]);
  });

  it("logs the error and cuts the response when headers were already sent, without printing it", async () => {
    const printed = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { egide, events } = setup();
    const error = new Error("token abc123");
    // vitest sets NODE_ENV to test, where Express never prints.
    const app = express().set("env", "development");
    app.use((_req, res, next) => {
      res.write("partial");
      next(error);
    });
    const { url } = await start(egide, app);

    await expect(fetch(`${url}/a`).then((response) => response.text())).rejects.toThrow();
    await new Promise((resolve) => setImmediate(resolve));

    expect(events).toEqual([{ type: "app.error", at: expect.any(String) as string, error }]);
    expect(printed).not.toHaveBeenCalled();
  });

  it("leaves the response alone when the error comes after its end", async () => {
    const { egide, events } = setup();
    const app = express();
    app.use((_req, res, next) => {
      res.end("done");
      next(new Error("late"));
    });
    const { url } = await start(egide, app);

    expect(await (await fetch(`${url}/a`)).text()).toBe("done");
    expect(events).toMatchObject([{ type: "app.error" }]);
  });

  it.each(["/a", "/nowhere"])("cuts a response that a middleware started and did not end, on %s", async (path) => {
    const { egide, events } = setup();
    egide.guard().get("/a", publicRoute, ok);
    const app = express();
    app.use((_req, res, next) => {
      res.write("partial");
      next();
    });
    const { url } = await start(egide, app);

    await expect(fetch(url + path).then((response) => response.text())).rejects.toThrow();

    expect(events).toMatchObject([
      { type: "app.error", error: new Error("egide: a middleware started the response without ending it") },
    ]);
  });

  it("answers 500 when a header set by a middleware makes the write fail", async () => {
    const { egide, events } = setup();
    egide.guard().get("/a", publicRoute, ok);
    const app = express();
    app.use((_req, res, next) => {
      res.set("Trailer", "Expires");
      next();
    });
    const { url } = await start(egide, app);

    const response = await fetch(`${url}/a`);

    expect(response.status).toBe(500);
    expect(await response.text()).toBe('{"error":"internal"}');
    expect(events).toMatchObject([{ type: "app.error", error: { code: "ERR_HTTP_TRAILER_INVALID" } }]);
  });

  it.each(["/a", "/accounts/%E0"])("cuts the connection on %s when the 500 cannot be written either", async (path) => {
    const { egide, events } = setup();
    egide.guard().get("/accounts/:id", withParam("id"), ok);
    const error = new Error("end is broken");
    const app = express();
    app.use((_req, res, next) => {
      res.end = () => {
        throw error;
      };
      next();
    });
    const { url } = await start(egide, app);

    await expect(fetch(url + path)).rejects.toThrow();

    expect(events).toMatchObject([
      { type: "app.error", error },
      { type: "app.error", error },
    ]);
  });

  it("drops the headers of the failed response and keeps the others", async () => {
    const { egide } = setup();
    const stale = {
      "Cache-Control": "public, max-age=3600",
      "Content-Encoding": "gzip",
      "Content-Language": "fr",
      "Content-Range": "bytes 0-1/2",
      ETag: '"1"',
      Expires: "Thu, 01 Jan 2099 00:00:00 GMT",
      "Last-Modified": "Thu, 01 Jan 2026 00:00:00 GMT",
    };
    const kept = {
      "Access-Control-Allow-Origin": "https://app.example",
      "Content-Security-Policy": "default-src 'self'",
      "Set-Cookie": "session=renewed",
      Vary: "Origin",
    };
    const app = express();
    app.use((_req, res, next) => {
      res.set({ ...stale, ...kept });
      next(new Error("boom"));
    });
    const { url } = await start(egide, app);

    const { status, headers } = await fetch(`${url}/a`);

    expect(status).toBe(500);
    for (const name of Object.keys(stale)) {
      expect(headers.get(name)).toBeNull();
    }
    for (const [name, value] of Object.entries(kept)) {
      expect(headers.get(name)).toBe(value);
    }
  });

  it("leaves client errors to an error handler mounted before install()", async () => {
    const { egide, events } = setup();
    const app = express();
    app.use((_req, _res, next) => {
      next(Object.assign(new Error("too many"), { status: 413 }));
    });
    app.use(clientErrors);
    const { url } = await start(egide, app);

    expect((await fetch(`${url}/a`)).status).toBe(413);
    expect(events).toEqual([]);
  });

  it("still answers when the log callback throws, and warns once for the app and its routes", async () => {
    const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
    const { egide } = setup({
      log: () => {
        throw new Error("disk full");
      },
    });
    const fail = (): never => {
      throw new Error("boom");
    };
    egide.guard().get("/a", publicRoute, fail);
    const { url } = await start(egide, express().use("/middleware", egide.unguarded(fail)));

    expect((await fetch(`${url}/a`)).status).toBe(500);
    expect((await fetch(`${url}/middleware`)).status).toBe(500);
    expect(warning.mock.calls).toEqual([["egide: log threw", { code: "EGIDE_LOG_FAILED" }]]);
  });
});
