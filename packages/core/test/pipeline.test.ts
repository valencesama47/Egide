import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { z } from "zod";
import { hashActor, hashIp } from "../src/hash.js";
import type { BodyResult } from "../src/input.js";
import { createJsonLogger, type LogEvent } from "../src/logger.js";
import type { HitResult } from "../src/types.js";
import { resolveCoreOptions, type MapError, type RateLimit, type RouteLimit } from "../src/options.js";
import { notFoundOutcome, type Outcome } from "../src/outcome.js";
import { createPipeline, type PipelineConfig, type PipelineRequest } from "../src/pipeline.js";
import { notFound, reply } from "../src/reply.js";
import { defineRoute, type CompiledRoute, type RouteInput } from "../src/route.js";
import type { InputSchema } from "../src/schema/infer.js";
import { MemoryStore } from "../src/store/memory-store.js";
import { createStoreGuard } from "../src/store/store-guard.js";
import type { Mode, Store } from "../src/types.js";

interface User {
  id: string;
}

interface Native {
  token: string | undefined;
}

type Who = "public" | "identified" | ((ctx: { user: User; input: RouteInput }) => unknown);

const HASH_KEY = "0123456789abcdef0123456789abcdef";
const NOW = Date.UTC(2026, 11, 12, 10, 0, 0);
const AT = new Date(NOW).toISOString();
const SOCKET_IP = "203.0.113.7";
const EMPTY: BodyResult = { kind: "empty" };
const JSON_TYPE = "application/json; charset=utf-8";

const owners = new Map([["a1", "alice"]]);
const ownsAccount: Who = ({ user, input }) => owners.get(input.params.id as string) === user.id;

interface RouteInit {
  method?: "GET" | "POST";
  pattern?: string;
  input?: { params?: InputSchema; query?: InputSchema; body?: InputSchema };
  who?: Who;
  limit?: RouteLimit;
  handler?: (ctx: { user: User | null; input: RouteInput }) => unknown;
}

/** GET /accounts/:id, owner only, unless overridden. */
function route(init: RouteInit = {}): CompiledRoute<User> {
  const pattern = init.pattern ?? "/accounts/:id";
  const input = init.input ?? (pattern.includes(":id") ? { params: z.strictObject({ id: z.string() }) } : undefined);
  return defineRoute<User>({
    method: init.method ?? "GET",
    pattern,
    paramNames: pattern.includes(":id") ? ["id"] : [],
    rules: {
      who: init.who ?? ownsAccount,
      ...(input === undefined ? {} : { input }),
      ...(init.limit === undefined ? {} : { limit: init.limit }),
    },
    handler: init.handler ?? (({ input: { params } }: { input: RouteInput }) => ({ id: params.id })),
  });
}

const createAccount = (init: RouteInit = {}): CompiledRoute<User> =>
  route({
    method: "POST",
    pattern: "/accounts",
    input: { body: z.strictObject({ label: z.string().max(80) }) },
    who: () => true,
    handler: ({ input }) => reply({ status: 201, headers: { Location: "/accounts/a2" }, body: input.body }),
    ...init,
  });

interface RequestInit {
  token?: string;
  ip?: string | undefined;
  xff?: string;
  params?: Record<string, unknown>;
  query?: Record<string, unknown>;
  body?: BodyResult;
}

type TestRequest = Omit<PipelineRequest<Native, User>, "readBody"> & { readBody: Mock<() => Promise<BodyResult>> };

function request(compiled: CompiledRoute<User>, init: RequestInit = {}): TestRequest {
  const params = init.params ?? (compiled.paramNames.includes("id") ? { id: "a1" } : {});
  return {
    native: { token: init.token },
    route: compiled,
    remoteAddress: "ip" in init ? init.ip : SOCKET_IP,
    forwardedFor: init.xff,
    params,
    query: init.query ?? {},
    readBody: vi.fn(() => Promise.resolve(init.body ?? EMPTY)),
  };
}

interface Setup {
  run: (req: PipelineRequest<Native, User>) => Promise<Outcome>;
  events: LogEvent[];
  store: MemoryStore;
  identify: Mock<(req: Native) => User | null>;
}

interface SetupInit {
  mode?: Mode;
  ipLimit?: RateLimit;
  trustProxy?: false | number;
  store?: Store;
  identify?: (req: Native) => unknown;
  log?: (event: LogEvent) => unknown;
  mapError?: MapError;
  now?: () => number;
  randomId?: () => string;
}

function setup(init: SetupInit = {}): Setup {
  const events: LogEvent[] = [];
  const store = new MemoryStore({ now: () => Date.now() });
  const options = resolveCoreOptions({
    mode: init.mode ?? "enforce",
    store: init.store ?? store,
    hashKey: HASH_KEY,
    trustProxy: init.trustProxy ?? false,
    log: init.log ?? ((event: LogEvent) => events.push(event)),
    ...(init.ipLimit === undefined ? {} : { ipLimit: init.ipLimit }),
    ...(init.mapError === undefined ? {} : { mapError: init.mapError }),
  });
  const storeGuard = createStoreGuard(options.store, {
    timeoutMs: options.storeTimeoutMs,
    onUnavailable: () => events.push({ type: "store.unavailable", at: AT }),
    now: () => Date.now(),
  });
  const identify = vi.fn(
    (init.identify ?? ((req: Native) => (req.token === undefined ? null : { id: req.token }))) as (
      req: Native,
    ) => User | null,
  );
  let ids = 0;
  const pipeline = createPipeline<Native, User>({
    options,
    identify,
    storeGuard,
    now: init.now ?? (() => NOW),
    randomId: init.randomId ?? (() => `inc-${String(++ids)}`),
  });
  return { run: (req) => pipeline.run(req), events, store, identify };
}

function json(outcome: Outcome): unknown {
  return JSON.parse(outcome.body?.toString("utf8") ?? "");
}

function expectError(outcome: Outcome, status: number, code: string): void {
  const body = `{"error":"${code}"}`;
  expect(outcome.status).toBe(status);
  expect(outcome.body?.toString("utf8")).toBe(body);
  expect(outcome.headers["Content-Type"]).toBe(JSON_TYPE);
  expect(outcome.headers["Content-Length"]).toBe(String(Buffer.byteLength(body)));
}

function incidents(events: LogEvent[]): Extract<LogEvent, { type: "incident" }>[] {
  return events.filter((event) => event.type === "incident");
}

const ipHash = hashIp(HASH_KEY, SOCKET_IP);
const aliceHash = hashActor(HASH_KEY, "alice");

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("createPipeline", () => {
  describe("responses", () => {
    it("answers 200 with a JSON body for a plain value", async () => {
      const { run, events } = setup();

      const outcome = await run(request(route(), { token: "alice" }));

      expect(outcome).toEqual({
        status: 200,
        headers: { "Content-Type": JSON_TYPE, "Content-Length": "11" },
        body: Buffer.from('{"id":"a1"}'),
      });
      expect(Object.isFrozen(outcome)).toBe(true);
      expect(Object.isFrozen(outcome.headers)).toBe(true);
      expect(events).toEqual([]);
    });

    it("counts Content-Length in bytes", async () => {
      const { run } = setup();

      const outcome = await run(request(route({ who: "public", handler: () => "\u00e9t\u00e9" })));

      expect(outcome.headers["Content-Length"]).toBe("7");
      expect(json(outcome)).toBe("\u00e9t\u00e9");
    });

    it("answers 204 without body or headers when the handler returns undefined", async () => {
      const { run } = setup();

      const outcome = await run(request(route({ handler: () => undefined }), { token: "alice" }));

      expect(outcome).toEqual({ status: 204, headers: {}, body: undefined });
    });

    it("sends a reply with its status, headers and JSON body", async () => {
      const { run } = setup();

      const outcome = await run(request(createAccount(), { token: "alice", body: { kind: "json", value: { label: "rent" } } }));

      expect(outcome.status).toBe(201);
      expect(outcome.headers).toEqual({ Location: "/accounts/a2", "Content-Type": JSON_TYPE, "Content-Length": "16" });
      expect(json(outcome)).toEqual({ label: "rent" });
    });

    it("sends a reply without body with its headers only", async () => {
      const { run } = setup();
      const handler = (): unknown => reply({ status: 202, headers: { "Set-Cookie": ["a=1", "b=2"] } });

      const outcome = await run(request(route({ handler }), { token: "alice" }));

      expect(outcome).toEqual({ status: 202, headers: { "Set-Cookie": ["a=1", "b=2"] }, body: undefined });
    });

    it("answers the canonical 404 for notFound() without any incident", async () => {
      const { run, events } = setup();

      const outcome = await run(request(route({ handler: () => notFound() }), { token: "alice" }));

      expectError(outcome, 404, "not_found");
      expect(events).toEqual([]);
    });

    it.each([
      ["sync", (): unknown => ({ ok: true })],
      ["async", async (): Promise<unknown> => Promise.resolve({ ok: true })],
    ])("awaits a %s handler", async (_kind, handler) => {
      const { run } = setup();

      const outcome = await run(request(route({ handler }), { token: "alice" }));

      expect(json(outcome)).toEqual({ ok: true });
    });

    it("gives the handler the identified user and the parsed input", async () => {
      const { run } = setup();
      const handler = vi.fn(() => undefined);
      const query = z.strictObject({ page: z.coerce.number() });

      await run(request(route({ handler, input: { params: z.strictObject({ id: z.string() }), query } }), {
        token: "alice",
        query: { page: "2" },
      }));

      expect(handler).toHaveBeenCalledWith({
        user: { id: "alice" },
        input: { params: { id: "a1" }, query: { page: 2 }, body: undefined },
      });
    });

    it("gives a public handler a null user for an anonymous caller", async () => {
      const { run } = setup();
      const handler = vi.fn(() => undefined);

      await run(request(route({ pattern: "/health", who: "public", handler })));

      expect(handler).toHaveBeenCalledWith({ user: null, input: { params: {}, query: {}, body: undefined } });
    });
  });

  describe("handler failures", () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;

    it.each([
      ["a throw", (): unknown => {
        throw new TypeError("boom");
      }],
      ["a rejection", (): Promise<unknown> => Promise.reject(new TypeError("boom"))],
      ["a BigInt", (): unknown => ({ amount: 10n })],
      ["a cycle", (): unknown => cycle],
      ["a function", (): unknown => () => undefined],
      ["a BigInt reply body", (): unknown => reply({ status: 201, body: 1n })],
      ["an invalid reply", (): unknown => ({ [Symbol.for("egide.reply")]: true, kind: "reply", status: 99, headers: {} })],
    ])("answers 500 internal for %s", async (_case, handler) => {
      const { run, events } = setup();

      const outcome = await run(request(route({ handler }), { token: "alice" }));

      expectError(outcome, 500, "internal");
      expect(events).toEqual([
        { type: "internal.error", at: AT, route: "GET /accounts/:id", stage: "handler", error: expect.any(Error) as Error },
      ]);
    });
  });

  describe("mapError", () => {
    class Conflict extends Error {}
    class Missing extends Error {}
    const mapError = vi.fn((error: unknown) => {
      if (error instanceof Conflict) {
        return reply({ status: 409, body: { error: "conflict" } });
      }
      return error instanceof Missing ? notFound() : undefined;
    });
    const throwing = (error: unknown) => (): never => {
      throw error;
    };
    const handlerEvent = { type: "internal.error", at: AT, route: "GET /accounts/:id", stage: "handler", error: expect.any(Error) as Error };

    afterEach(() => {
      mapError.mockClear();
    });

    it("answers the reply that mapError returns and logs nothing", async () => {
      const { run, events } = setup({ mapError });
      const error = new Conflict("taken");

      const outcome = await run(request(route({ handler: throwing(error) }), { token: "alice" }));

      expectError(outcome, 409, "conflict");
      expect(mapError).toHaveBeenCalledWith(error);
      expect(events).toEqual([]);
    });

    it("maps the rejection of an async handler", async () => {
      const { run, events } = setup({ mapError });

      const outcome = await run(request(route({ handler: () => Promise.reject(new Conflict()) }), { token: "alice" }));

      expectError(outcome, 409, "conflict");
      expect(events).toEqual([]);
    });

    it("answers the canonical 404, byte for byte, for notFound()", async () => {
      const { run, events } = setup({ mapError });

      const outcome = await run(request(route({ handler: throwing(new Missing()) }), { token: "alice" }));

      const canonical = notFoundOutcome();
      expect(outcome).toEqual(canonical);
      expect(outcome.body?.equals(canonical.body ?? Buffer.alloc(0))).toBe(true);
      expect(events).toEqual([]);
    });

    it("answers 500 and logs the handler error when mapError returns undefined", async () => {
      const { run, events } = setup({ mapError });

      const outcome = await run(request(route({ handler: throwing(new TypeError("boom")) }), { token: "alice" }));

      expectError(outcome, 500, "internal");
      expect(events).toEqual([handlerEvent]);
    });

    it.each([
      ["a 200 reply", (): unknown => reply({ status: 200, body: { ok: true } })],
      ["a 404 reply", (): unknown => reply({ status: 404, body: { error: "missing" } })],
      ["a 500 reply", (): unknown => reply({ status: 500 })],
      ["a plain object", (): unknown => ({ status: 409 })],
      ["a string", (): unknown => "conflict"],
      ["an invalid reply", (): unknown => ({ [Symbol.for("egide.reply")]: true, kind: "reply", status: 99, headers: {} })],
    ])("answers 500 and logs both errors when mapError returns %s", async (_case, mapper) => {
      const { run, events } = setup({ mapError: mapper as MapError });

      const outcome = await run(request(route({ handler: throwing(new Conflict()) }), { token: "alice" }));

      expectError(outcome, 500, "internal");
      expect(events).toEqual([
        handlerEvent,
        { type: "internal.error", at: AT, route: "GET /accounts/:id", stage: "mapError", error: expect.any(Error) as Error },
      ]);
    });

    it("answers 500 and logs both errors when mapError throws", async () => {
      const failure = new RangeError("mapper bug");
      const { run, events } = setup({ mapError: throwing(failure) });

      const outcome = await run(request(route({ handler: throwing(new Conflict()) }), { token: "alice" }));

      expectError(outcome, 500, "internal");
      expect(events).toEqual([
        handlerEvent,
        { type: "internal.error", at: AT, route: "GET /accounts/:id", stage: "mapError", error: failure },
      ]);
    });

    it.each([
      ["resolves", (): Promise<unknown> => Promise.resolve(reply({ status: 409 }))],
      ["rejects", (): Promise<unknown> => Promise.reject(new Error("async mapper"))],
    ])("answers 500 to an async mapError that %s, without an unhandled rejection", async (_case, mapper) => {
      const { run, events } = setup({ mapError: mapper as unknown as MapError });

      const outcome = await run(request(route({ handler: throwing(new Conflict()) }), { token: "alice" }));
      await new Promise((resolve) => setImmediate(resolve));

      expectError(outcome, 500, "internal");
      expect(events).toEqual([
        handlerEvent,
        expect.objectContaining({ stage: "mapError", error: expect.objectContaining({ message: "egide: mapError must be synchronous" }) as Error }),
      ]);
    });

    it.each([
      ["a BigInt", (): unknown => ({ amount: 10n })],
      ["an invalid reply", (): unknown => ({ [Symbol.for("egide.reply")]: true, kind: "reply", status: 99, headers: {} })],
    ])("never maps the error of a result Egide cannot send, such as %s", async (_case, handler) => {
      const mapAll = vi.fn(() => reply({ status: 400, body: { error: "bad" } }));
      const { run, events } = setup({ mapError: mapAll });

      const outcome = await run(request(route({ handler }), { token: "alice" }));

      expectError(outcome, 500, "internal");
      expect(mapAll).not.toHaveBeenCalled();
      expect(events).toEqual([handlerEvent]);
    });

    it.each([
      ["notFound()", (): unknown => notFound(), 404],
      ["a 409 reply", (): unknown => reply({ status: 409 }), 409],
      ["a value", (): unknown => ({ id: "a1" }), 200],
    ])("does not call mapError when the handler returns %s", async (_case, handler, status) => {
      const { run } = setup({ mapError });

      expect((await run(request(route({ handler }), { token: "alice" }))).status).toBe(status);
      expect(mapError).not.toHaveBeenCalled();
    });

    it("points at mapError when it returns a reply that cannot be sent", async () => {
      const { run, events } = setup({ mapError: () => reply({ status: 409, body: { amount: 10n } }) });

      const outcome = await run(request(route({ handler: throwing(new Conflict()) }), { token: "alice" }));

      expectError(outcome, 500, "internal");
      expect(events).toEqual([
        handlerEvent,
        expect.objectContaining({ stage: "mapError", error: expect.objectContaining({ message: "egide: mapError returned an invalid reply" }) as Error }),
      ]);
    });

    it("never maps an error thrown by who, identify or an input schema", async () => {
      const throwingWho = route({ who: throwing(new Conflict()) });
      const throwingSchema = route({
        input: {
          params: z.strictObject({
            id: z.string().refine(() => {
              throw new Conflict();
            }),
          }),
        },
      });

      for (const [compiled, identify] of [
        [throwingWho, undefined],
        [throwingSchema, undefined],
        [route(), throwing(new Conflict())],
      ] as const) {
        const { run } = setup({ mapError, ...(identify === undefined ? {} : { identify }) });
        expectError(await run(request(compiled, { token: "alice" })), 500, "internal");
      }
      expect(mapError).not.toHaveBeenCalled();
    });
  });

  describe("order of checks", () => {
    it("answers 401 to an anonymous caller on a private route without reading the body", async () => {
      const { run, events, store } = setup();
      const req = request(createAccount(), { body: { kind: "json", value: { label: 1, isAdmin: true } } });

      const outcome = await run(req);

      expectError(outcome, 401, "unauthenticated");
      expect(req.readBody).not.toHaveBeenCalled();
      expect(events).toEqual([]);
      expect(await store.getScore(ipHash, 600_000)).toBe(0);
    });

    it.each(["enforce", "observe"] as const)(
      "answers 401 to an anonymous caller on an identified route and 200 to any identified user in %s mode",
      async (mode) => {
        const handler = vi.fn(({ user }: { user: User | null }) => ({ id: user?.id }));
        const { run, events } = setup({ mode });
        const compiled = route({ pattern: "/me", who: "identified", handler });

        expectError(await run(request(compiled)), 401, "unauthenticated");
        expect(handler).not.toHaveBeenCalled();
        const outcome = await run(request(compiled, { token: "bob" }));

        expect(outcome.status).toBe(200);
        expect(handler).toHaveBeenCalledTimes(1);
        expect(events).toEqual([]);
      },
    );

    it("counts a request against the route limit before validating it", async () => {
      const { run } = setup();
      const compiled = createAccount({ limit: { max: 2, per: "1m" } });
      const invalid = { kind: "json", value: { label: 1 } } as const;

      expect((await run(request(compiled, { token: "alice", body: invalid }))).status).toBe(400);
      expect((await run(request(compiled, { token: "alice", body: invalid }))).status).toBe(400);
      const third = await run(request(compiled, { token: "alice", body: { kind: "json", value: { label: "ok" } } }));

      expectError(third, 429, "rate_limited");
    });

    it("applies the route limit to anonymous callers before the 401", async () => {
      const { run } = setup();
      const compiled = route({ limit: { max: 1, per: "1m" } });

      expect((await run(request(compiled))).status).toBe(401);
      const second = await run(request(compiled));

      expectError(second, 429, "rate_limited");
    });

    it("applies ipLimit before identify, which is not called once the IP is blocked", async () => {
      const { run, identify } = setup({ ipLimit: { max: 1, per: "1m" } });

      await run(request(route(), { token: "alice" }));
      const blocked = await run(request(route(), { token: "alice" }));

      expectError(blocked, 429, "rate_limited");
      expect(identify).toHaveBeenCalledTimes(1);
    });

    it("validates input before who", async () => {
      const who = vi.fn(() => true);
      const { run } = setup();

      const outcome = await run(request(route({ who }), { token: "alice", params: { id: 1 } }));

      expect(outcome.status).toBe(400);
      expect(who).not.toHaveBeenCalled();
    });
  });

  describe("identify", () => {
    it("passes the native request to identify", async () => {
      const { run, identify } = setup();
      const req = request(route(), { token: "alice" });

      await run(req);

      expect(identify).toHaveBeenCalledWith(req.native);
    });

    it.each([
      ["a throw", (): unknown => {
        throw new Error("db down");
      }],
      ["a rejection", (): Promise<unknown> => Promise.reject(new Error("db down"))],
      ["undefined", (): unknown => undefined],
      ["a string", (): unknown => "alice"],
      ["an object without id", (): unknown => ({ name: "alice" })],
      ["a numeric id", (): unknown => ({ id: 1 })],
      ["an empty id", (): unknown => ({ id: "" })],
    ])("answers 500 internal for %s", async (_case, identify) => {
      const { run, events } = setup({ identify });
      const handler = vi.fn();
      const req = request(route({ who: "public", handler }), { token: "alice" });

      const outcome = await run(req);

      expectError(outcome, 500, "internal");
      expect(req.readBody).not.toHaveBeenCalled();
      expect(handler).not.toHaveBeenCalled();
      expect(events).toEqual([
        { type: "internal.error", at: AT, route: "GET /accounts/:id", stage: "identify", error: expect.any(Error) as Error },
      ]);
    });

    it("does not check isolations, even for an isolated actor in enforce mode", async () => {
      const store = new MemoryStore();
      await store.isolate(aliceHash, 60_000);
      const isIsolated = vi.spyOn(store, "isIsolated");
      const { run } = setup({ store });

      expect((await run(request(route(), { token: "alice" }))).status).toBe(200);
      expect(isIsolated).not.toHaveBeenCalled();
    });

    it("makes one store call per configured limit on a request that raises no incident", async () => {
      const store = new MemoryStore();
      const spies = (["hit", "addScore", "getScore", "isolate", "isIsolated"] as const).map((method) =>
        vi.spyOn(store, method),
      );
      const { run } = setup({ store, ipLimit: { max: 10, per: "1m" } });

      expect((await run(request(route({ limit: { max: 10, per: "1m" } }), { token: "alice" }))).status).toBe(200);
      expect((await run(request(route({ pattern: "/health", who: "public" })))).status).toBe(200);

      expect(spies.map((spy) => spy.mock.calls.length)).toEqual([3, 0, 0, 0, 0]);
    });
  });

  describe("who", () => {
    it("answers the canonical 404, byte for byte, when who refuses", async () => {
      const handler = vi.fn();
      const { run, events } = setup();

      const denied = await run(request(route({ handler }), { token: "bob" }));
      const fromHandler = await run(request(route({ handler: () => notFound() }), { token: "alice" }));

      const canonical = notFoundOutcome();
      for (const outcome of [denied, fromHandler]) {
        expect(outcome).toEqual(canonical);
        expect(outcome.body?.equals(canonical.body ?? Buffer.alloc(0))).toBe(true);
      }
      expect(handler).not.toHaveBeenCalled();
      expect(incidents(events)).toEqual([
        {
          type: "incident",
          id: "inc-1",
          at: AT,
          route: "GET /accounts/:id",
          actorHash: hashActor(HASH_KEY, "bob"),
          signal: "access.denied",
          score: 25,
          action: "log",
          mode: "enforce",
        },
      ]);
    });

    it.each([["yes"], [1], [{}], [[true]], [Promise.resolve("true")], [null], [undefined]])(
      "treats %j as a refusal",
      async (result) => {
        const handler = vi.fn();
        const { run } = setup();

        const outcome = await run(request(route({ who: () => result, handler }), { token: "alice" }));

        expectError(outcome, 404, "not_found");
        expect(handler).not.toHaveBeenCalled();
      },
    );

    it("awaits an async who", async () => {
      const { run } = setup();

      const outcome = await run(request(route({ who: () => Promise.resolve(true) }), { token: "alice" }));

      expect(outcome.status).toBe(200);
    });

    it.each([
      ["a throw", (): unknown => {
        throw new Error("lookup failed");
      }],
      ["a rejection", (): Promise<unknown> => Promise.reject(new Error("lookup failed"))],
    ])("answers 500 on %s, without calling the handler or signalling access.denied", async (_case, who) => {
      const handler = vi.fn();
      const { run, events } = setup();

      const outcome = await run(request(route({ who, handler }), { token: "alice" }));

      expectError(outcome, 500, "internal");
      expect(handler).not.toHaveBeenCalled();
      expect(events).toEqual([
        { type: "internal.error", at: AT, route: "GET /accounts/:id", stage: "who", error: expect.any(Error) as Error },
      ]);
    });

    it("still answers 404 in observe mode", async () => {
      const handler = vi.fn();
      const { run, events } = setup({ mode: "observe" });

      const outcome = await run(request(route({ handler }), { token: "bob" }));

      expectError(outcome, 404, "not_found");
      expect(handler).not.toHaveBeenCalled();
      expect(incidents(events)[0]).toMatchObject({ signal: "access.denied", action: "log", mode: "observe" });
    });
  });

  describe("input", () => {
    it("refuses an undeclared body field with 400 and an input.invalid incident", async () => {
      const handler = vi.fn();
      const { run, events } = setup();

      const outcome = await run(
        request(createAccount({ handler }), { token: "alice", body: { kind: "json", value: { label: "x", isAdmin: true } } }),
      );

      expectError(outcome, 400, "invalid_input");
      expect(handler).not.toHaveBeenCalled();
      expect(events).toEqual([
        {
          type: "incident",
          id: "inc-1",
          at: AT,
          route: "POST /accounts",
          actorHash: aliceHash,
          signal: "input.invalid",
          score: 5,
          action: "log",
          mode: "enforce",
          issues: [{ path: ["body"], code: "unrecognized_keys" }],
          issueCount: 1,
          unknownKeys: 1,
        },
      ]);
    });

    it("reports issues of every slot with declared paths only, ten at most", async () => {
      const body = z.strictObject({
        items: z.array(z.strictObject({ n: z.number() })),
        nested: z.strictObject({ ok: z.boolean() }),
      });
      const query = z.strictObject({ page: z.coerce.number() });
      const params = z.strictObject({ id: z.uuid() });
      const compiled = route({ method: "POST", input: { params, query, body }, who: () => true });
      const { run, events } = setup();
      const value = {
        items: Array.from({ length: 12 }, () => ({ n: "x" })),
        nested: { ok: true, secretKey: 1, otherKey: 2 },
      };

      await run(request(compiled, { token: "alice", query: { page: "abc", extra: "1" }, body: { kind: "json", value } }));

      const [incident] = incidents(events);
      expect(incident?.issueCount).toBe(16);
      expect(incident?.unknownKeys).toBe(3);
      expect(incident?.issues).toHaveLength(10);
      expect(incident?.issues?.slice(0, 4)).toEqual([
        { path: ["params", "id"], code: "invalid_format" },
        { path: ["query", "page"], code: "invalid_type" },
        { path: ["query"], code: "unrecognized_keys" },
        { path: ["body", "items", 0, "n"], code: "invalid_type" },
      ]);
      expect(JSON.stringify(incident)).not.toMatch(/secretKey|otherKey|extra/);
    });

    it("counts a key refused by every option of a union once", async () => {
      const body = z.union([z.strictObject({ a: z.string() }), z.strictObject({ b: z.string() })]);
      const { run, events } = setup();

      await run(request(createAccount({ input: { body } }), { token: "alice", body: { kind: "json", value: { c: 1 } } }));
      await run(
        request(createAccount({ input: { body } }), { token: "alice", body: { kind: "json", value: { a: "x", c: 1, d: 2 } } }),
      );

      expect(incidents(events).map((incident) => incident.unknownKeys)).toEqual([1, 2]);
    });

    it.each<[string, RequestInit]>([
      ["a body that could not be read", { body: { kind: "invalid" } }],
      ["a JSON body on a route without body schema", { body: { kind: "json", value: {} } }],
      ["a query key on a route without query schema", { query: { debug: "1" } }],
      ["a path parameter on a route without params schema", { params: { id: "a1" } }],
    ])("refuses %s", async (_case, init) => {
      const { run, events } = setup();

      const outcome = await run(request(route({ pattern: "/health", who: "public" }), init));

      expectError(outcome, 400, "invalid_input");
      expect(incidents(events)).toHaveLength(1);
    });

    it("validates an empty body against the body schema", async () => {
      const { run } = setup();
      const optional = createAccount({ input: { body: z.strictObject({ label: z.string() }).optional() }, handler: () => "ok" });

      expect((await run(request(createAccount(), { token: "alice" }))).status).toBe(400);
      expect((await run(request(optional, { token: "alice" }))).status).toBe(200);
    });

    it("answers 500 when a check returns a promise, without calling the handler", async () => {
      const handler = vi.fn();
      const { run, events } = setup();
      const body = z.strictObject({ label: z.string().refine((label) => Promise.resolve(label !== "taken")) });

      const outcome = await run(
        request(createAccount({ input: { body }, handler }), { token: "alice", body: { kind: "json", value: { label: "free" } } }),
      );

      expectError(outcome, 500, "internal");
      expect(handler).not.toHaveBeenCalled();
      expect(events).toMatchObject([
        {
          type: "internal.error",
          stage: "input",
          error: { message: "egide: an input schema holds an async check or transform: do it in who or in the handler" },
        },
      ]);
    });

    it("reads the body once", async () => {
      const { run } = setup();
      const req = request(createAccount(), { token: "alice", body: { kind: "json", value: { label: "x" } } });

      await run(req);

      expect(req.readBody).toHaveBeenCalledTimes(1);
    });

    it.each<[string, BodyResult | undefined, boolean]>([
      ["a schema callback throws", { kind: "json", value: { label: "x" } }, true],
      ["readBody rejects", undefined, false],
    ])("answers 500 when %s", async (_case, body, throwingSchema) => {
      const { run, events } = setup();
      const schema = z.strictObject({
        label: z.string().transform(() => {
          throw new TypeError("bad");
        }),
      });
      const compiled = createAccount(throwingSchema ? { input: { body: schema } } : {});
      const req = request(compiled, { token: "alice", ...(body === undefined ? {} : { body }) });
      if (!throwingSchema) {
        req.readBody.mockRejectedValue(new Error("socket reset"));
      }

      const outcome = await run(req);

      expectError(outcome, 500, "internal");
      expect(events).toEqual([
        { type: "internal.error", at: AT, route: "POST /accounts", stage: "input", error: expect.any(Error) as Error },
      ]);
    });

    it("still refuses invalid input in observe mode", async () => {
      const { run } = setup({ mode: "observe" });

      const outcome = await run(request(createAccount(), { token: "alice", body: { kind: "json", value: { isAdmin: true } } }));

      expect(outcome.status).toBe(400);
    });

    it("still answers 401 in observe mode", async () => {
      const { run } = setup({ mode: "observe" });

      expect((await run(request(route()))).status).toBe(401);
    });

    it("stops without a signal when the client leaves while the body is read", async () => {
      const { run, events } = setup();
      const handler = vi.fn();

      await run(request(createAccount({ handler }), { token: "alice", body: { kind: "aborted" } }));

      expect(events).toEqual([]);
      expect(handler).not.toHaveBeenCalled();
    });
  });

  describe("rate limits", () => {
    it("answers 429 with Retry-After to the 6th request with a limit of 5", async () => {
      vi.useFakeTimers({ now: NOW });
      const { run, events } = setup();
      const compiled = route({ limit: { max: 5, per: "1m" } });

      for (let index = 0; index < 5; index++) {
        expect((await run(request(compiled, { token: "alice" }))).status).toBe(200);
      }
      // One request is refilled every 12 s, so 6.5 s are left after 5.5 s.
      vi.advanceTimersByTime(5_500);
      const sixth = await run(request(compiled, { token: "alice" }));

      expectError(sixth, 429, "rate_limited");
      expect(sixth.headers["Retry-After"]).toBe("7");
      expect(Object.keys(sixth.headers).toSorted()).toEqual(["Content-Length", "Content-Type", "Retry-After"]);
      expect(incidents(events)).toEqual([
        {
          type: "incident",
          id: "inc-1",
          at: AT,
          route: "GET /accounts/:id",
          actorHash: aliceHash,
          signal: "limit.exceeded",
          limit: "route",
          score: 15,
          action: "block",
          mode: "enforce",
        },
      ]);
    });

    it("logs but does not block in observe mode", async () => {
      const handler = vi.fn(() => "ok");
      const { run, events } = setup({ mode: "observe" });
      const compiled = route({ limit: { max: 5, per: "1m" }, handler });

      const outcomes = [];
      for (let index = 0; index < 6; index++) {
        outcomes.push(await run(request(compiled, { token: "alice" })));
      }

      expect(outcomes.map((outcome) => outcome.status)).toEqual([200, 200, 200, 200, 200, 200]);
      expect(handler).toHaveBeenCalledTimes(6);
      expect(incidents(events)).toEqual([
        expect.objectContaining({ signal: "limit.exceeded", limit: "route", action: "block", mode: "observe", score: 15 }),
      ]);
    });

    it("does not block on ipLimit in observe mode", async () => {
      const { run, events } = setup({ mode: "observe", ipLimit: { max: 1, per: "1m" } });

      await run(request(route(), { token: "alice" }));
      const second = await run(request(route(), { token: "alice" }));

      expect(second.status).toBe(200);
      expect(incidents(events)).toEqual([
        expect.objectContaining({ signal: "limit.exceeded", limit: "ip", actorHash: ipHash, action: "block", mode: "observe" }),
      ]);
    });

    it("logs one incident per limit passed in observe mode", async () => {
      const { run, events } = setup({ mode: "observe", ipLimit: { max: 1, per: "1m" } });
      const compiled = route({ limit: { max: 1, per: "1m" } });

      await run(request(compiled, { token: "alice" }));
      const second = await run(request(compiled, { token: "alice" }));

      expect(second.status).toBe(200);
      expect(incidents(events)).toEqual([
        expect.objectContaining({ limit: "ip", actorHash: ipHash }),
        expect.objectContaining({ limit: "route", actorHash: aliceHash }),
      ]);
    });

    it("keys an identified user's limit on the account, whatever the IP", async () => {
      const { run } = setup();
      const compiled = route({ limit: { max: 1, per: "1m" } });

      await run(request(compiled, { token: "alice", ip: "198.51.100.1" }));
      const outcome = await run(request(compiled, { token: "alice", ip: "198.51.100.2" }));

      expect(outcome.status).toBe(429);
    });

    it("keeps separate route limits per route", async () => {
      const { run } = setup();
      const limit = { max: 1, per: "1m" } as const;

      await run(request(route({ limit }), { token: "alice" }));
      const other = await run(request(route({ pattern: "/accounts/:id/history", limit }), { token: "alice" }));

      expect(other.status).toBe(200);
    });

    it("keys the limit on the socket IP when X-Forwarded-For is forged and trustProxy is false", async () => {
      const { run } = setup({ ipLimit: { max: 5, per: "1m" } });
      const compiled = route({ pattern: "/health", who: "public", handler: () => "ok" });

      const statuses = [];
      for (let index = 0; index < 6; index++) {
        statuses.push((await run(request(compiled, { xff: `10.0.${String(index)}.1` }))).status);
      }

      expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    });

    it("reads X-Forwarded-For through a trusted proxy", async () => {
      const { run } = setup({ ipLimit: { max: 1, per: "1m" }, trustProxy: 1 });
      const compiled = route({ pattern: "/health", who: "public", handler: () => "ok" });

      await run(request(compiled, { xff: "198.51.100.1" }));
      const otherClient = await run(request(compiled, { xff: "198.51.100.2" }));
      const sameClient = await run(request(compiled, { xff: "198.51.100.1" }));

      expect(otherClient.status).toBe(200);
      expect(sameClient.status).toBe(429);
    });

    it("puts requests without a socket address in one shared bucket", async () => {
      const { run } = setup({ ipLimit: { max: 1, per: "1m" } });
      const compiled = route({ pattern: "/health", who: "public", handler: () => "ok" });

      await run(request(compiled, { ip: undefined }));

      expect((await run(request(compiled, { ip: undefined }))).status).toBe(429);
    });

    it.each([[undefined], [null], [5], [{}], [{ allowed: "false" }], [{ allowed: 0 }], [{ count: 9, resetMs: 1_000 }]])(
      "fails open on a store whose hit answers %j",
      async (value) => {
        const store = new MemoryStore();
        vi.spyOn(store, "hit").mockResolvedValue(value as HitResult);
        const { run, events } = setup({ store, ipLimit: { max: 1, per: "1m" } });
        const compiled = route({ limit: { max: 1, per: "1m" } });

        await run(request(compiled, { token: "alice" }));
        const outcome = await run(request(compiled, { token: "alice" }));

        expect(outcome.status).toBe(200);
        expect(incidents(events)).toEqual([]);
      },
    );

    it("sends Retry-After: 1 when the store answers a retry that is not a number", async () => {
      const store = new MemoryStore();
      vi.spyOn(store, "hit").mockResolvedValue({ allowed: false, retryAfterMs: "60000" as unknown as number });
      const { run } = setup({ store, ipLimit: { max: 1, per: "1m" } });

      const outcome = await run(request(route(), { token: "alice" }));

      expect(outcome.headers["Retry-After"]).toBe("1");
    });
  });

  describe("scores", () => {
    it("accumulates points across requests and signals", async () => {
      vi.useFakeTimers({ now: NOW });
      const { run, events, store } = setup();
      const invalid = { kind: "json", value: { label: 1 } } as const;

      await run(request(createAccount(), { token: "alice", body: invalid }));
      await run(request(createAccount(), { token: "alice", body: invalid }));
      await run(request(route(), { token: "alice", params: { id: "missing" } }));

      expect(incidents(events).map((incident) => incident.score)).toEqual([5, 10, 35]);
      expect(await store.getScore(aliceHash, 600_000)).toBe(35);
    });

    it.each([[undefined], [null], ["25"], [{ score: 25 }], [Number.NaN], [Infinity]])(
      "logs a score of 0 when the store's addScore answers %j",
      async (value) => {
        const store = new MemoryStore();
        vi.spyOn(store, "addScore").mockResolvedValue(value as unknown as number);
        const { run, events } = setup({ store });

        const outcome = await run(request(route(), { token: "bob" }));

        expect(outcome.status).toBe(404);
        expect(incidents(events)[0]?.score).toBe(0);
      },
    );

    it("rounds incident scores to two decimals", async () => {
      const store = new MemoryStore();
      vi.spyOn(store, "addScore").mockResolvedValue(37.456_789);
      const { run, events } = setup({ store });

      await run(request(route(), { token: "bob" }));

      expect(incidents(events)[0]?.score).toBe(37.46);
    });

    it("scores an anonymous caller by IP", async () => {
      const { run, events } = setup();

      await run(request(route({ pattern: "/health", who: "public" }), { query: { x: "1" } }));

      expect(incidents(events)[0]).toMatchObject({ actorHash: ipHash, score: 5 });
    });

    it("decays scores with a 10 minute half-life", async () => {
      vi.useFakeTimers({ now: NOW });
      const { run, events } = setup();

      await run(request(route(), { token: "bob" }));
      vi.advanceTimersByTime(600_000);
      await run(request(route(), { token: "bob" }));

      expect(incidents(events).map((incident) => incident.score)).toEqual([25, 37.5]);
    });
  });

  describe("store unavailable", () => {
    function hangingStore(): Store {
      const pending = (): Promise<never> => new Promise(() => undefined);
      return { hit: pending, addScore: pending, getScore: pending, isolate: pending, isIsolated: pending };
    }

    async function settle(promise: Promise<Outcome>): Promise<Outcome> {
      await vi.runAllTimersAsync();
      return promise;
    }

    it("skips limits and scores but still enforces validation and who", async () => {
      vi.useFakeTimers({ now: NOW });
      const { run, events } = setup({ store: hangingStore(), ipLimit: { max: 1, per: "1m" } });
      const limited = route({ limit: { max: 1, per: "1m" } });

      const first = await settle(run(request(limited, { token: "alice" })));
      const second = await settle(run(request(limited, { token: "alice" })));
      const denied = await settle(run(request(limited, { token: "bob" })));
      const invalid = await settle(run(request(createAccount(), { token: "alice", body: { kind: "json", value: {} } })));

      expect([first.status, second.status, denied.status, invalid.status]).toEqual([200, 200, 404, 400]);
      expect(events.filter((event) => event.type === "store.unavailable")).toHaveLength(1);
      expect(incidents(events).map((incident) => [incident.signal, incident.score])).toEqual([
        ["access.denied", 0],
        ["input.invalid", 0],
      ]);
    });

    describe("with onStoreFailure: refuse", () => {
      const refusing = { max: 5, per: "15m", onStoreFailure: "refuse" } as const;

      function failingStore(): Store {
        const store = new MemoryStore({ now: () => Date.now() });
        vi.spyOn(store, "hit").mockRejectedValue(new Error("connection lost"));
        return store;
      }

      it("answers 503 with Retry-After when the store times out, and never reaches who or the handler", async () => {
        vi.useFakeTimers({ now: NOW });
        const who = vi.fn(() => true);
        const handler = vi.fn(() => "ok");
        const { run } = setup({ store: hangingStore() });

        const outcome = await settle(run(request(route({ limit: refusing, who, handler }), { token: "alice" })));

        expectError(outcome, 503, "unavailable");
        expect(outcome.headers["Retry-After"]).toBe("2");
        expect(who).not.toHaveBeenCalled();
        expect(handler).not.toHaveBeenCalled();
      });

      it("answers 503 when the store rejects", async () => {
        const { run } = setup({ store: failingStore() });

        const outcome = await run(request(route({ limit: refusing }), { token: "alice" }));

        expectError(outcome, 503, "unavailable");
      });

      it("answers 503 to an anonymous caller of a public route", async () => {
        const { run } = setup({ store: failingStore() });
        const login = route({ pattern: "/login", method: "POST", who: "public", limit: refusing, input: {} });

        const outcome = await run(request(login));

        expectError(outcome, 503, "unavailable");
      });

      it("treats a verdict it cannot read as a store failure", async () => {
        const store = new MemoryStore();
        vi.spyOn(store, "hit").mockResolvedValue({} as HitResult);
        const { run } = setup({ store });

        const outcome = await run(request(route({ limit: refusing }), { token: "alice" }));

        expectError(outcome, 503, "unavailable");
      });

      it("logs an incident of its own, without a score and without touching the store", async () => {
        const store = failingStore();
        const addScore = vi.spyOn(store, "addScore");
        const { run, events } = setup({ store });

        await run(request(route({ limit: refusing }), { token: "alice" }));

        expect(incidents(events)).toEqual([
          {
            type: "incident",
            id: "inc-1",
            at: AT,
            route: "GET /accounts/:id",
            actorHash: aliceHash,
            signal: "store.unavailable",
            limit: "route",
            score: 0,
            action: "refuse",
            mode: "enforce",
          },
        ]);
        expect(addScore).not.toHaveBeenCalled();
      });

      it("only logs in observe mode", async () => {
        const { run, events } = setup({ mode: "observe", store: failingStore() });

        const outcome = await run(request(route({ limit: refusing }), { token: "alice" }));

        expect(outcome.status).toBe(200);
        expect(incidents(events)).toEqual([
          expect.objectContaining({ signal: "store.unavailable", action: "refuse", mode: "observe" }),
        ]);
      });

      it("leaves other routes and ipLimit on their default during the same outage", async () => {
        const { run } = setup({ store: failingStore(), ipLimit: { max: 1, per: "1m" } });

        const plain = await run(request(route({ limit: { max: 5, per: "15m" } }), { token: "alice" }));
        const explicit = await run(
          request(route({ limit: { max: 5, per: "15m", onStoreFailure: "allow" } }), { token: "alice" }),
        );
        const unlimited = await run(request(route(), { token: "alice" }));

        expect([plain.status, explicit.status, unlimited.status]).toEqual([200, 200, 200]);
      });

      it("keeps the normal 429 while the store works", async () => {
        const { run, events } = setup();
        const compiled = route({ limit: { max: 1, per: "1m", onStoreFailure: "refuse" } });

        await run(request(compiled, { token: "alice" }));
        const second = await run(request(compiled, { token: "alice" }));

        expectError(second, 429, "rate_limited");
        expect(incidents(events).map((incident) => incident.signal)).toEqual(["limit.exceeded"]);
      });
    });

    it("spends at most storeTimeoutMs on the store per request", async () => {
      vi.useFakeTimers({ now: NOW });
      const { run } = setup({ store: hangingStore(), ipLimit: { max: 1, per: "1m" } });
      const compiled = route({ limit: { max: 1, per: "1m" }, who: () => false });

      const pending = run(request(compiled, { token: "alice" }));
      await vi.advanceTimersByTimeAsync(50);

      await expect(pending).resolves.toMatchObject({ status: 404 });
    });
  });

  describe("logging", () => {
    it("never writes input values, keys, headers or Zod messages to the default log", async () => {
      const lines: string[] = [];
      const { run } = setup({ log: createJsonLogger((line) => lines.push(line)), ipLimit: { max: 3, per: "1m" } });
      const body = z.strictObject({ password: z.string().min(12), label: z.string() });
      const compiled = createAccount({ input: { body, query: z.strictObject({ page: z.coerce.number() }) } });

      await run(
        request(compiled, {
          token: "alice-token-value",
          query: { page: "page-value", tokenParam: "query-secret" },
          body: { kind: "json", value: { password: "hunter2", label: 42, isAdminSecret: true } },
        }),
      );
      await run(request(route({ who: () => false }), { token: "alice-token-value" }));
      await run(request(route(), { token: "alice-token-value" }));
      await run(request(route(), { token: "alice-token-value" }));

      const output = lines.join("");
      expect(lines).toHaveLength(4);
      const forbidden = [
        ...["hunter2", "page-value", "query-secret", "tokenParam", "isAdminSecret", "alice-token-value"],
        ...["Invalid", "expected", "message", SOCKET_IP],
      ];
      for (const value of forbidden) {
        expect(output).not.toContain(value);
      }
    });

    it("answers the request when the log callback throws", async () => {
      const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
      const { run } = setup({
        log: () => {
          throw new Error("disk full");
        },
      });

      const outcome = await run(request(route(), { token: "bob" }));

      expect(outcome.status).toBe(404);
      expect(warning).toHaveBeenCalledWith("egide: log threw", { code: "EGIDE_LOG_FAILED" });
    });

    it("catches a rejection from an async log callback", async () => {
      const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
      const { run } = setup({ log: () => Promise.reject(new Error("disk full")) });

      const outcome = await run(request(route(), { token: "bob" }));
      await new Promise((resolve) => setImmediate(resolve));

      expect(outcome.status).toBe(404);
      expect(warning).toHaveBeenCalledWith("egide: log threw", { code: "EGIDE_LOG_FAILED" });
    });

    it("catches a rejection from a thenable that is not a native promise", async () => {
      const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
      const thenable = {
        then(_resolve: unknown, reject: (reason: unknown) => void): void {
          reject(new Error("disk full"));
        },
      };
      const { run } = setup({ log: () => thenable });

      const outcome = await run(request(route(), { token: "bob" }));
      await new Promise((resolve) => setImmediate(resolve));

      expect(outcome.status).toBe(404);
      expect(warning).toHaveBeenCalledWith("egide: log threw", { code: "EGIDE_LOG_FAILED" });
    });

    it("warns about a failing log callback at most once a minute", async () => {
      const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
      const { run } = setup({
        log: () => {
          throw new Error("disk full");
        },
      });

      await run(request(route(), { token: "bob" }));
      await run(request(route(), { token: "bob" }));

      expect(warning).toHaveBeenCalledTimes(1);
    });

    it.each([[Number.NaN], [Infinity], [1e20]])("falls back to the system clock when the clock gives %d", async (at) => {
      const { run, events } = setup({ now: () => at });
      const before = Date.now();

      const outcome = await run(request(route(), { token: "bob" }));

      expect(outcome.status).toBe(404);
      expect(Date.parse(incidents(events)[0]?.at ?? "")).toBeGreaterThanOrEqual(before);
    });

    it("uses crypto.randomUUID and the wall clock by default", async () => {
      const events: LogEvent[] = [];
      const options = resolveCoreOptions({
        mode: "enforce",
        store: new MemoryStore(),
        hashKey: HASH_KEY,
        trustProxy: false,
        log: (event) => events.push(event),
      });
      const storeGuard = createStoreGuard(options.store, { timeoutMs: 50, onUnavailable: () => undefined });
      const pipeline = createPipeline<Native, User>({ options, storeGuard, identify: () => ({ id: "bob" }) });
      const before = Date.now();

      await pipeline.run(request(route()));

      const [incident] = incidents(events);
      expect(incident?.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(Date.parse(incident?.at ?? "")).toBeGreaterThanOrEqual(before);
    });
  });

  describe("safety net", () => {
    function expectCanonical500(outcome: Outcome): void {
      expectError(outcome, 500, "internal");
    }

    const pipelineError = { type: "internal.error", at: AT, route: "GET /accounts/:id", stage: "pipeline" };

    it("answers 500 when a store result has a throwing getter, before the body is read", async () => {
      const store = new MemoryStore();
      const hit = {
        get allowed(): boolean {
          throw new Error("getter");
        },
        retryAfterMs: 1_000,
      };
      vi.spyOn(store, "hit").mockResolvedValue(hit);
      const { run, events } = setup({ store, ipLimit: { max: 1, per: "1m" } });
      const req = request(route(), { token: "alice" });

      const outcome = await run(req);

      expectCanonical500(outcome);
      expect(req.readBody).not.toHaveBeenCalled();
      expect(events).toEqual([{ ...pipelineError, error: expect.any(Error) as Error }]);
    });

    it("answers 500 when randomId throws, after the body was read", async () => {
      const { run, events } = setup({
        randomId: () => {
          throw new Error("no entropy");
        },
      });

      const outcome = await run(request(route(), { token: "bob" }));

      expectCanonical500(outcome);
      expect(events).toEqual([{ ...pipelineError, error: expect.any(Error) as Error }]);
    });

    it.each<[string, RequestInit]>([
      ["after the body was read", { token: "bob" }],
      ["before the body was read", { token: "" }],
    ])("answers 500 when the clock's valueOf throws %s", async (_case, init) => {
      const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
      const clock = {
        valueOf(): number {
          throw new Error("clock");
        },
      };
      const { run, events } = setup({ now: () => clock as unknown as number });

      const pending = run(request(route(), init));

      await expect(pending).resolves.toBeDefined();
      expectCanonical500(await pending);
      expect(events).toEqual([]);
      expect(warning).toHaveBeenCalledWith("egide: internal.error event could not be built", {
        code: "EGIDE_EVENT_FAILED",
      });
    });

    it("answers 500 when the store guard throws", async () => {
      const options = resolveCoreOptions({
        mode: "enforce",
        store: new MemoryStore(),
        hashKey: HASH_KEY,
        trustProxy: false,
        log: () => undefined,
      });
      const storeGuard = {
        forRequest: () => {
          throw new Error("guard");
        },
      };
      const pipeline = createPipeline<Native, User>({ options, storeGuard, identify: () => null });

      expectCanonical500(await pipeline.run(request(route())));
    });
  });

  describe("configuration", () => {
    const options = resolveCoreOptions({ mode: "enforce", store: new MemoryStore(), hashKey: HASH_KEY, trustProxy: false });
    const storeGuard = createStoreGuard(options.store, { timeoutMs: 50, onUnavailable: () => undefined });

    it("requires identify to be a function", () => {
      const config = { options, storeGuard, identify: "token" } as unknown as PipelineConfig<Native, User>;

      expect(() => createPipeline(config)).toThrow("egide: identify must be a function");
    });

    it.each([["now"], ["randomId"]])("refuses a %s that is not a function", (name) => {
      const config = { options, storeGuard, identify: () => null, [name]: 1 } as unknown as PipelineConfig<Native, User>;

      expect(() => createPipeline(config)).toThrow("egide: now and randomId must be functions");
    });
  });
});
