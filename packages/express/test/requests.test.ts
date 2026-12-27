import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore, notFound, reply, secret, type LogEvent } from "@egide-js/core";
import express from "express";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";
import {
  closeAfterTest,
  open,
  readResponse,
  send,
  setup,
  start,
  statusOf,
  withoutDate,
  type Running,
} from "./helpers.js";

const idParams = z.strictObject({ id: z.string() });
const BOB = { authorization: "bob" };

function signals(events: LogEvent[]): string[] {
  return events.map((event) => (event.type === "incident" ? event.signal : event.type));
}

describe("refusals look like unknown routes", () => {
  async function startAccounts(mode: "enforce" | "observe" = "enforce"): Promise<Running & { handler: () => unknown }> {
    const { egide } = setup({ mode });
    const handler = vi.fn(() => ({ balance: 10 }));
    const accounts = egide.guard({ prefix: "/accounts" });
    accounts.get("/:id", { input: { params: idParams }, who: ({ user }) => user.id === "alice" }, handler);
    accounts.put(
      "/:id",
      { input: { params: idParams, body: z.strictObject({ label: z.string() }) }, who: ({ user }) => user.id === "alice" },
      handler,
    );
    egide.guard({ prefix: "/tenants/:id" }).get("/", { input: { params: idParams }, who: () => true }, handler);
    return { ...(await start(egide)), handler };
  }

  const AUTH = "Authorization: bob";

  it.each<[string, string[]]>([
    ["a wrong method", ["POST /accounts/a1 HTTP/1.1", AUTH]],
    ["an unknown path under the same prefix", ["GET /accounts/a1/history HTTP/1.1", AUTH]],
    ["the bare prefix", ["GET /accounts HTTP/1.1", AUTH]],
    ["OPTIONS on a route", ["OPTIONS /accounts/a1 HTTP/1.1", AUTH]],
    ["OPTIONS on an unknown route", ["OPTIONS /nowhere HTTP/1.1", AUTH]],
    ["a malformed URI in a parameter", ["GET /accounts/%E0 HTTP/1.1", AUTH]],
    ["a malformed URI in a prefix parameter", ["GET /tenants/%E0 HTTP/1.1", AUTH]],
    ["OPTIONS with a malformed URI", ["OPTIONS /accounts/%E0 HTTP/1.1", AUTH]],
    ["a who refusal", ["GET /accounts/a1 HTTP/1.1", AUTH]],
  ])("answers %s with the bytes of an unknown route", async (_case, lines) => {
    const { port, handler } = await startAccounts();

    const unknown = await send(port, ["GET /nowhere HTTP/1.1", AUTH]);
    const response = await send(port, lines);

    expect(unknown).toMatch(/^HTTP\/1\.1 404 Not Found\r\n/);
    expect(unknown).toMatch(/\r\n\r\n\{"error":"not_found"\}$/);
    expect(withoutDate(response)).toBe(withoutDate(unknown));
    expect(handler).not.toHaveBeenCalled();
  });

  it("answers the same bytes when the request has a body", async () => {
    const { port, handler } = await startAccounts();
    const body = '{"label":"x"}';
    const head = [AUTH, "Content-Type: application/json", `Content-Length: ${String(body.length)}`];

    const refused = await send(port, ["PUT /accounts/a1 HTTP/1.1", ...head], body);
    const unknown = await send(port, ["PUT /nowhere HTTP/1.1", ...head], body);

    expect(statusOf(refused)).toBe(404);
    expect(withoutDate(refused)).toBe(withoutDate(unknown));
    expect(handler).not.toHaveBeenCalled();
  });

  it.each(["/accounts/a1", "/accounts/a1/history", "/accounts/%E0"])(
    "answers HEAD %s like HEAD on an unknown route",
    async (path) => {
      const { port } = await startAccounts();

      const unknown = await send(port, ["HEAD /nowhere HTTP/1.1", AUTH]);
      const response = await send(port, [`HEAD ${path} HTTP/1.1`, AUTH]);

      expect(statusOf(unknown)).toBe(404);
      expect(unknown).toContain("Content-Length: 21\r\n");
      expect(unknown).toMatch(/\r\n\r\n$/);
      expect(withoutDate(response)).toBe(withoutDate(unknown));
    },
  );

  it("answers HEAD like an unknown route when the path only has a POST route", async () => {
    const { egide } = setup();
    egide.guard().post("/transfers", { who: () => true }, () => undefined);
    const { port } = await start(egide);

    const unknown = await send(port, ["HEAD /nowhere HTTP/1.1", AUTH]);
    const response = await send(port, ["HEAD /transfers HTTP/1.1", AUTH]);

    expect(withoutDate(response)).toBe(withoutDate(unknown));
  });

  it("still refuses in observe mode", async () => {
    const { url, handler } = await startAccounts("observe");

    const response = await fetch(`${url}/accounts/a1`, { headers: BOB });

    expect(response.status).toBe(404);
    expect(handler).not.toHaveBeenCalled();
  });

  it("answers a notFound() result with the same bytes", async () => {
    const { egide } = setup();
    egide.guard().get("/a", { who: "public" }, () => notFound());
    const { port } = await start(egide);

    const unknown = await send(port, ["GET /nowhere HTTP/1.1"]);

    expect(withoutDate(await send(port, ["GET /a HTTP/1.1"]))).toBe(withoutDate(unknown));
  });

  it("answers an error that mapError turns into notFound() with the same bytes", async () => {
    class Missing extends Error {}
    const { egide, events } = setup({ mapError: (error) => (error instanceof Missing ? notFound() : undefined) });
    egide.guard().get("/a", { who: "public" }, () => {
      throw new Missing();
    });
    const { port } = await start(egide);

    const unknown = await send(port, ["GET /nowhere HTTP/1.1"]);

    expect(withoutDate(await send(port, ["GET /a HTTP/1.1"]))).toBe(withoutDate(unknown));
    expect(events).toEqual([]);
  });
});

describe("input", () => {
  it("refuses an undeclared body field", async () => {
    const { egide, events } = setup();
    const handler = vi.fn();
    egide.guard().post("/users", { input: { body: z.strictObject({ name: z.string() }) }, who: () => true }, handler);
    const { url } = await start(egide);

    const response = await fetch(`${url}/users`, {
      method: "POST",
      headers: { ...BOB, "content-type": "application/json" },
      body: JSON.stringify({ name: "bob", isAdmin: true }),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_input" });
    expect(handler).not.toHaveBeenCalled();
    expect(signals(events)).toEqual(["input.invalid"]);
  });

  it("validates the null-prototype query object of Express", async () => {
    const { egide } = setup();
    const query = z.strictObject({ page: z.coerce.number(), tag: z.array(z.string()) });
    egide.guard().get("/list", { input: { query }, who: "public" }, ({ input }) => input.query);
    const { url } = await start(egide);

    const valid = await fetch(`${url}/list?page=2&tag=a&tag=b`);
    const unknownKey = await fetch(`${url}/list?page=2&tag=a&tag=b&isAdmin=1`);

    expect(await valid.json()).toEqual({ page: 2, tag: ["a", "b"] });
    expect(unknownKey.status).toBe(400);
  });

  it("passes the parameters of the prefix and of the path, decoded", async () => {
    const { egide, events } = setup();
    const params = z.strictObject({ tenant: z.string(), id: z.string() });
    egide
      .guard({ prefix: "/tenants/:tenant" })
      .get("/accounts/:id", { input: { params }, who: () => false, limit: { max: 9, per: "1m" } }, () => undefined);
    egide
      .guard({ prefix: "/t/:tenant" })
      .get("/accounts/:id", { input: { params }, who: "public" }, ({ input }) => input.params);
    const { url } = await start(egide);

    const response = await fetch(`${url}/T/acme%20inc/Accounts/a%2F1/`);
    await fetch(`${url}/tenants/acme/accounts/a1`, { headers: BOB });

    expect(await response.json()).toEqual({ tenant: "acme inc", id: "a/1" });
    expect(events).toMatchObject([{ signal: "access.denied", route: "GET /tenants/:tenant/accounts/:id" }]);
  });
});

describe("limits", () => {
  function limited(options: Parameters<typeof setup>[0]): ReturnType<typeof setup> {
    const context = setup(options);
    context.egide.guard().get("/a", { who: "public", limit: { max: 5, per: "1m" } }, () => "ok");
    return context;
  }

  async function hit(url: string, times: number, headers?: (index: number) => Record<string, string>): Promise<number[]> {
    const statuses: number[] = [];
    for (let index = 0; index < times; index++) {
      const response = await fetch(`${url}/a`, { headers: headers?.(index) ?? {} });
      await response.arrayBuffer();
      statuses.push(response.status);
    }
    return statuses;
  }

  it("blocks the sixth request in enforce mode", async () => {
    const { egide, events } = limited({});
    const { url } = await start(egide);

    expect(await hit(url, 5)).toEqual([200, 200, 200, 200, 200]);
    const blocked = await fetch(`${url}/a`);

    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(blocked.headers.get("connection")).toBe("keep-alive");
    expect(await blocked.json()).toEqual({ error: "rate_limited" });
    expect(signals(events)).toEqual(["limit.exceeded"]);
  });

  it("only logs the sixth request in observe mode", async () => {
    const { egide, events } = limited({ mode: "observe" });
    const { url } = await start(egide);

    expect(await hit(url, 6)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(signals(events)).toEqual(["limit.exceeded"]);
  });

  const forged = (index: number): Record<string, string> => ({ "x-forwarded-for": `198.51.100.${String(index)}` });

  it("limits the socket address when X-Forwarded-For is forged without a trusted proxy", async () => {
    const { egide } = limited({});
    const { url } = await start(egide);

    expect((await hit(url, 6, forged)).at(-1)).toBe(429);
  });

  it("reads X-Forwarded-For behind a trusted proxy, whatever the app's trust proxy setting", async () => {
    const { egide } = limited({ trustProxy: 1 });
    const { url } = await start(egide, express().set("trust proxy", false));

    expect((await hit(url, 6, forged)).at(-1)).toBe(200);
  });
});

describe("unidentified callers", () => {
  it("get a 401 before the body is read, and the connection is closed", async () => {
    const { egide, events } = setup();
    const handler = vi.fn();
    egide.guard().post("/users", { input: { body: z.strictObject({ name: z.string() }) }, who: () => true }, handler);
    const { port } = await start(egide);

    // The announced body never comes: an answer means nothing waited for it.
    const head = ["POST /users HTTP/1.1", "Content-Type: application/json", "Content-Length: 5000"];
    const response = await send(port, head, '{"name":');

    expect(statusOf(response)).toBe(401);
    expect(response).toContain("Connection: close\r\n");
    expect(response).toMatch(/\{"error":"unauthenticated"\}$/);
    expect(handler).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it.each<[string, string[]]>([
    ["without a body", []],
    ["with an empty body", ["Content-Length: 0"]],
  ])("keeps the connection of a request %s", async (_case, headers) => {
    const { egide } = setup();
    egide.guard().post("/users", { who: () => true }, () => undefined);
    const { port } = await start(egide);

    const response = await send(port, ["POST /users HTTP/1.1", ...headers]);

    expect(statusOf(response)).toBe(401);
    expect(response).toContain("Connection: keep-alive\r\n");
  });

  it("get a 401 and not a 400 for an invalid input", async () => {
    const { egide } = setup();
    egide.guard().get("/users", { who: () => true }, () => undefined);
    const { url } = await start(egide);

    expect((await fetch(`${url}/users?isAdmin=1`)).status).toBe(401);
  });
});

describe("identify", () => {
  it.each([
    ["a value", { id: "alice" }],
    ["a promise", Promise.resolve({ id: "alice" })],
  ])("accepts %s", async (_case, user) => {
    const { egide } = setup({ identify: () => user });
    egide.guard().get("/me", { who: () => true }, (ctx) => ctx.user);
    const { url } = await start(egide);

    expect(await (await fetch(`${url}/me`)).json()).toEqual({ id: "alice" });
  });

  it("answers 500 when it rejects", async () => {
    const error = new Error("database down");
    const { egide, events } = setup({ identify: () => Promise.reject(error) });
    egide.guard().get("/me", { who: () => true }, () => "ok");
    const { url } = await start(egide);

    const response = await fetch(`${url}/me`);

    expect(response.status).toBe(500);
    expect(await response.text()).toBe('{"error":"internal"}');
    expect(events).toMatchObject([{ type: "internal.error", stage: "identify", route: "GET /me", error }]);
  });
});

describe("responses", () => {
  it("sends the status, headers and body of a reply", async () => {
    const { egide } = setup();
    const headers = { Location: "/a/1", "Set-Cookie": ["a=1", "b=2"] };
    egide.guard().post("/a", { who: "public" }, () => reply({ status: 201, headers, body: { id: "\u00e9" } }));
    const { url } = await start(egide);

    const response = await fetch(`${url}/a`, { method: "POST" });

    expect(response.status).toBe(201);
    expect(response.headers.get("location")).toBe("/a/1");
    expect(response.headers.getSetCookie()).toEqual(["a=1", "b=2"]);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("etag")).toBeNull();
    expect(await response.json()).toEqual({ id: "\u00e9" });
  });

  it.each([
    ["undefined", () => undefined, 204],
    ["a 204 reply", () => reply({ status: 204 }), 204],
    ["a 304 reply", () => reply({ status: 304 }), 304],
  ])("sends no body and no length for %s", async (_case, handler, status) => {
    const { egide } = setup();
    egide.guard().get("/a", { who: "public" }, handler);
    const { port } = await start(egide);

    const response = await send(port, ["GET /a HTTP/1.1"]);

    expect(statusOf(response)).toBe(status);
    expect(response).not.toMatch(/content-length|transfer-encoding/i);
    expect(response).toMatch(/\r\n\r\n$/);
  });

  it.each([
    ["a JSON body", () => ({ balance: 10 })],
    ["no body", () => reply({ status: 200, headers: { "X-Total": "3" } })],
    ["a 204", () => undefined],
  ])("answers HEAD with the headers of GET for %s", async (_case, handler) => {
    const { egide } = setup();
    egide.guard().get("/a", { who: "public" }, handler);
    const { port } = await start(egide);

    const get = await send(port, ["GET /a HTTP/1.1"]);
    const head = await send(port, ["HEAD /a HTTP/1.1"]);

    expect(withoutDate(head)).toBe(withoutDate(get.slice(0, get.indexOf("\r\n\r\n") + 4)));
  });

  it("keeps the headers set by earlier middleware", async () => {
    const { egide } = setup();
    egide.guard().get("/a", { who: "public" }, () =>
      reply({ status: 200, headers: { Vary: "Accept", "Set-Cookie": "b=2", "Cache-Control": "no-store" } }),
    );
    const app = express();
    app.use((_req, res, next) => {
      res.set({ Vary: "Origin", "Set-Cookie": "a=1", "Cache-Control": "public", "X-Frame-Options": "DENY" });
      next();
    });
    const { url } = await start(egide, app);

    const { headers } = await fetch(`${url}/a`);

    expect(headers.get("x-powered-by")).toBe("Express");
    expect(headers.get("x-frame-options")).toBe("DENY");
    expect(headers.get("vary")).toBe("Origin, Accept");
    expect(headers.getSetCookie()).toEqual(["a=1", "b=2"]);
    expect(headers.get("cache-control")).toBe("no-store");
  });

  it("drops the caching headers of earlier middleware from errors, not those of a reply", async () => {
    const { egide } = setup();
    const guard = egide.guard();
    guard.get("/a", { who: "public", limit: { max: 1, per: "1m" } }, () => "ok");
    guard.get("/gone", { who: "public" }, () =>
      reply({ status: 410, headers: { "Cache-Control": "max-age=5" }, body: "gone" }),
    );
    const app = express();
    app.use((_req, res, next) => {
      res.set({ "Cache-Control": "public, max-age=60", "X-Frame-Options": "DENY" });
      next();
    });
    const { url } = await start(egide, app);

    const responses = [];
    for (const path of ["/a", "/a", "/nowhere", "/gone"]) {
      responses.push(await fetch(url + path));
    }

    expect(responses.map(({ status, headers }) => [status, headers.get("cache-control")])).toEqual([
      [200, "public, max-age=60"],
      [429, null],
      [404, null],
      [410, "max-age=5"],
    ]);
    expect(responses.map(({ headers }) => headers.get("x-frame-options"))).toEqual(["DENY", "DENY", "DENY", "DENY"]);
  });

  it("masks secrets", async () => {
    const { egide } = setup();
    const body = z.strictObject({ password: secret(z.string()) });
    egide.guard().post("/a", { input: { body }, who: "public" }, ({ input }) => input.body);
    const { url } = await start(egide);

    const response = await fetch(`${url}/a`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"password":"hunter2"}',
    });

    expect(await response.text()).toBe('{"password":"[secret]"}');
  });

  it("answers 500 without details when the handler throws", async () => {
    const { egide, events } = setup();
    egide.guard().get("/a", { who: "public" }, () => {
      throw new Error("password is hunter2");
    });
    const { url } = await start(egide);

    const response = await fetch(`${url}/a`);

    expect(response.status).toBe(500);
    expect(await response.text()).toBe('{"error":"internal"}');
    expect(events).toMatchObject([{ type: "internal.error", stage: "handler", route: "GET /a" }]);
  });

  it("answers 500 when a reply sets a header that Node would refuse to write", async () => {
    const { egide, events } = setup();
    egide.guard().get("/a", { who: "public" }, () => reply({ status: 200, headers: { Trailer: "Expires" }, body: 1 }));
    const { url } = await start(egide);

    const response = await fetch(`${url}/a`);

    expect(response.status).toBe(500);
    expect(await response.text()).toBe('{"error":"internal"}');
    expect(events).toMatchObject([{ type: "internal.error", stage: "handler", route: "GET /a" }]);
  });

  it("leaves the response alone when a middleware answered first", async () => {
    const { egide, events } = setup();
    const pending = Promise.withResolvers<undefined>();
    egide.guard().get("/a", { who: "public" }, () => pending.promise);
    const app = express();
    app.use(
      "/a",
      egide.unguarded((_req, res, next) => {
        next();
        res.status(503).end("timeout");
      }),
    );
    const { url } = await start(egide, app);

    const response = await fetch(`${url}/a`);
    pending.resolve(undefined);
    await pending.promise;

    expect(response.status).toBe(503);
    expect((await fetch(`${url}/nowhere`)).status).toBe(404);
    expect(events).toEqual([]);
  });
});

describe("store and client address", () => {
  it("logs store.unavailable and still answers when the store fails", async () => {
    const store = new MemoryStore();
    store.hit = () => Promise.reject(new Error("down"));
    const { egide, events } = setup({ store });
    egide.guard().get("/a", { who: "public", limit: { max: 1, per: "1m" } }, () => "ok");
    const { url } = await start(egide);

    expect((await fetch(`${url}/a`)).status).toBe(200);
    expect(events).toEqual([{ type: "store.unavailable", at: expect.any(String) as string }]);
  });

  it("answers 503 on a route with onStoreFailure: refuse, and 200 on the others, when the store fails", async () => {
    const store = new MemoryStore();
    store.hit = () => Promise.reject(new Error("down"));
    const { egide, events } = setup({ store });
    const handler = vi.fn(() => "ok");
    egide.guard().get("/a", { who: "public", limit: { max: 1, per: "1m", onStoreFailure: "refuse" } }, handler);
    egide.guard().get("/b", { who: "public", limit: { max: 1, per: "1m" } }, handler);
    const { url } = await start(egide);

    const refused = await fetch(`${url}/a`);
    const allowed = await fetch(`${url}/b`);

    expect(refused.status).toBe(503);
    expect(refused.headers.get("retry-after")).toBe("2");
    expect(await refused.json()).toEqual({ error: "unavailable" });
    expect(allowed.status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(events.map((event) => event.type)).toEqual(["store.unavailable", "incident"]);
    expect(events[1]).toMatchObject({ signal: "store.unavailable", action: "refuse", limit: "route" });
  });

  it("warns once when requests come through a Unix socket", async () => {
    const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
    onTestFinished(() => {
      warning.mockRestore();
    });
    const { egide } = setup();
    egide.guard().get("/a", { who: "public" }, () => "ok");
    const app = express();
    egide.install(app);
    const directory = mkdtempSync(join(tmpdir(), "egide-"));
    onTestFinished(() => {
      rmSync(directory, { recursive: true, force: true });
    });
    const socketPath = join(directory, "http.sock");
    const server = createServer(app);
    closeAfterTest(server);
    await new Promise<void>((resolve) => {
      server.listen(socketPath, resolve);
    });
    const get = (): Promise<number | undefined> =>
      new Promise((resolve, reject) => {
        httpRequest({ socketPath, path: "/a" }, (res) => {
          res.resume();
          resolve(res.statusCode);
        })
          .on("error", reject)
          .end();
      });

    expect([await get(), await get()]).toEqual([200, 200]);
    expect(warning.mock.calls.filter(([message]) => String(message).startsWith("egide: "))).toEqual([
      [expect.stringContaining("Unix socket"), { code: "EGIDE_NO_CLIENT_ADDRESS" }],
    ]);
  });

  it("does not warn over TCP", async () => {
    const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
    onTestFinished(() => {
      warning.mockRestore();
    });
    const { egide } = setup();
    egide.guard().get("/a", { who: "public" }, () => "ok");
    const { url } = await start(egide);

    await fetch(`${url}/a`);

    expect(warning).not.toHaveBeenCalled();
  });
});

it("serves several requests on one connection", async () => {
  const { egide } = setup();
  egide.guard().get("/a", { who: "public" }, () => "ok");
  const { port } = await start(egide);
  const socket = open(port);

  for (const status of [200, 404, 200]) {
    const response = readResponse(socket);
    socket.write(`GET ${status === 200 ? "/a" : "/b"} HTTP/1.1\r\nHost: test\r\n\r\n`);
    expect(statusOf(await response)).toBe(status);
    socket.removeAllListeners("data");
  }
});
