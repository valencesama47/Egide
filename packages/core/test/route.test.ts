import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineRoute, type RouteDefinition } from "../src/route.js";

const handler = async (): Promise<undefined> => Promise.resolve(undefined);
const who = (): boolean => true;
const params = z.strictObject({ id: z.uuid() });

function route(overrides: Partial<Record<keyof RouteDefinition, unknown>> = {}): RouteDefinition {
  return {
    method: "GET",
    pattern: "/accounts/:id",
    paramNames: ["id"],
    rules: { input: { params }, who },
    handler,
    ...overrides,
  } as RouteDefinition;
}

describe("defineRoute", () => {
  it("compiles a private route", () => {
    const compiled = defineRoute(route({ rules: { input: { params }, who, limit: { max: 60, per: "1m" } } }));

    expect(compiled).toEqual({
      method: "GET",
      routeId: "GET /accounts/:id",
      paramNames: ["id"],
      schemas: { params, query: undefined, body: undefined },
      limit: { max: 60, windowMs: 60_000, onStoreFailure: "allow" },
      handler,
      isPublic: false,
      who,
    });
  });

  it("compiles a public route without input", () => {
    const compiled = defineRoute(route({ pattern: "/health", paramNames: [], rules: { who: "public" } }));

    expect(compiled).toMatchObject({
      routeId: "GET /health",
      isPublic: true,
      who: undefined,
      limit: undefined,
      schemas: { params: undefined, query: undefined, body: undefined },
    });
  });

  it("compiles who \"identified\" to a private route whose who always agrees", () => {
    const compiled = defineRoute(route({ rules: { input: { params }, who: "identified" } }));

    expect(compiled.isPublic).toBe(false);
    expect(compiled.who).toBeTypeOf("function");
    expect(compiled.who?.({ user: { id: "a1" }, input: { params: {}, query: {}, body: {} } })).toBe(true);
  });

  it("keeps query and body schemas", () => {
    const query = z.strictObject({ page: z.coerce.number() });
    const body = z.strictObject({ label: z.string() });
    const compiled = defineRoute(
      route({ method: "POST", pattern: "/accounts", paramNames: [], rules: { input: { query, body }, who } }),
    );

    expect(compiled.routeId).toBe("POST /accounts");
    expect(compiled.schemas).toEqual({ params: undefined, query, body });
  });

  it.each(["GET", "POST", "PUT", "PATCH", "DELETE"])("accepts the %s method", (method) => {
    expect(defineRoute(route({ method })).method).toBe(method);
  });

  it("freezes the compiled route", () => {
    const compiled = defineRoute(route());

    expect(Object.isFrozen(compiled)).toBe(true);
    expect(Object.isFrozen(compiled.paramNames)).toBe(true);
    expect(Object.isFrozen(compiled.schemas)).toBe(true);
    const limited = defineRoute(route({ rules: { input: { params }, who, limit: { max: 1, per: "1m" } } }));
    expect(Object.isFrozen(limited.limit)).toBe(true);
  });

  it("copies the parameter names and the rules it reads", () => {
    const paramNames = ["id"];
    const rules: Record<string, unknown> = { input: { params }, who };
    const compiled = defineRoute(route({ paramNames, rules }));
    paramNames.push("other");
    rules.who = "public";

    expect(compiled.paramNames).toEqual(["id"]);
    expect(compiled.isPublic).toBe(false);
  });

  describe("definition", () => {
    it.each([null, "GET /", 1])("refuses %j", (definition) => {
      expect(() => defineRoute(definition as unknown as RouteDefinition)).toThrow(
        "egide: route definition must be an object",
      );
    });

    it.each(["HEAD", "OPTIONS", "get", "", undefined])("refuses the method %j", (method) => {
      expect(() => defineRoute(route({ method }))).toThrow(
        "egide: route method must be one of GET, POST, PUT, PATCH, DELETE",
      );
    });

    it.each(["accounts", "", undefined, 1])("refuses the pattern %j", (pattern) => {
      expect(() => defineRoute(route({ pattern }))).toThrow('egide: route pattern must be a string starting with "/"');
    });

    it("refuses paramNames that are not an array", () => {
      expect(() => defineRoute(route({ paramNames: "id" }))).toThrow(
        "egide: GET /accounts/:id: paramNames must be an array",
      );
    });

    it.each([[[""]], [[1]], [[undefined]]])("refuses the parameter names %j", (paramNames) => {
      expect(() => defineRoute(route({ paramNames }))).toThrow(
        "egide: GET /accounts/:id: path parameter names must be non-empty strings",
      );
    });

    it("refuses a parameter name given twice", () => {
      expect(() => defineRoute(route({ pattern: "/a/:id/:id", paramNames: ["id", "id"] }))).toThrow(
        "egide: GET /a/:id/:id: a path parameter name appears twice",
      );
    });
  });

  describe("rules", () => {
    it.each([undefined, null, "public"])("refuses rules %j", (rules) => {
      expect(() => defineRoute(route({ rules }))).toThrow("egide: GET /accounts/:id: rules must be an object");
    });

    it("refuses an unknown rule", () => {
      expect(() => defineRoute(route({ rules: { input: { params }, who, limt: { max: 1, per: "1m" } } }))).toThrow(
        'egide: GET /accounts/:id: unknown rule "limt", expected input, who or limit',
      );
    });

    it.each([
      ["missing", undefined],
      ["null", null],
      ["true", true],
      ["another string", "Public"],
      ["a misspelled identified", "Identified"],
      ["an object", { public: true }],
    ])("refuses who when it is %s", (_name, value) => {
      expect(() => defineRoute(route({ rules: { input: { params }, who: value } }))).toThrow(
        'egide: GET /accounts/:id: who is required and must be "public", "identified" or a function',
      );
    });

    it("refuses a route without a who key", () => {
      expect(() => defineRoute(route({ rules: { input: { params } } }))).toThrow(
        'egide: GET /accounts/:id: who is required and must be "public", "identified" or a function',
      );
    });

    it("refuses a handler that is not a function", () => {
      expect(() => defineRoute(route({ handler: { run: handler } }))).toThrow(
        "egide: GET /accounts/:id: handler must be a function",
      );
    });

    it.each([
      [{ max: 1, per: "1m", onStoreFailure: "deny" }, 'egide: GET /accounts/:id: limit.onStoreFailure must be "allow" or "refuse"'],
      [{ max: 1, per: "1m", burst: 2 }, 'egide: GET /accounts/:id: limit has an unknown key "burst", expected max, per or onStoreFailure'],
      [{ max: 0, per: "1m" }, "egide: GET /accounts/:id: limit.max must be a positive integer"],
      [{ max: 1, per: "1 minute" }, "egide: GET /accounts/:id: limit.per must be a duration greater than 0"],
      ["60/1m", "egide: GET /accounts/:id: limit must be an object with max and per"],
    ])("refuses the limit %j", (limit, message) => {
      expect(() => defineRoute(route({ rules: { input: { params }, who, limit } }))).toThrow(message);
    });
  });

  describe("input", () => {
    it.each([null, "body", 1])("refuses input %j", (input) => {
      expect(() => defineRoute(route({ rules: { input, who } }))).toThrow(
        "egide: GET /accounts/:id: input must be an object with params, query or body",
      );
    });

    it("refuses an unknown input slot", () => {
      expect(() => defineRoute(route({ rules: { input: { params, bdy: z.strictObject({}) }, who } }))).toThrow(
        'egide: GET /accounts/:id: unknown input "bdy", expected params, query or body',
      );
    });

    it("treats an explicitly undefined slot as absent", () => {
      const compiled = defineRoute(route({ rules: { input: { params, body: undefined }, who } }));
      expect(compiled.schemas.body).toBeUndefined();
    });

    it.each([
      ["params", { params: z.object({ id: z.string() }) }, "params must be a z.strictObject"],
      ["query", { params, query: z.string() }, "query must be a z.strictObject at the top level"],
      ["body", { params, body: z.strictObject({ meta: z.record(z.string(), z.string()) }) }, "body.meta is a z.record"],
    ])("checks the %s schema", (_slot, input, message) => {
      expect(() => defineRoute(route({ rules: { input, who } }))).toThrow(`egide: GET /accounts/:id: ${message}`);
    });
  });

  describe("path parameters", () => {
    it("requires a params schema when the path has parameters", () => {
      expect(() => defineRoute(route({ rules: { who } }))).toThrow(
        "egide: GET /accounts/:id: path parameters need an input.params schema with keys id",
      );
    });

    it("refuses a params schema when the path has no parameters", () => {
      expect(() => defineRoute(route({ pattern: "/accounts", paramNames: [] }))).toThrow(
        "egide: GET /accounts: input.params is set but the path has no parameters",
      );
    });

    it.each([
      ["a missing key", z.strictObject({ id: z.string() }), ["id", "slug"]],
      ["an extra key", z.strictObject({ id: z.string(), slug: z.string() }), ["id"]],
      ["another key", z.strictObject({ accountId: z.string() }), ["id"]],
    ])("refuses %s", (_name, schema, paramNames) => {
      expect(() => defineRoute(route({ paramNames, rules: { input: { params: schema }, who } }))).toThrow(
        "must match the path parameters",
      );
    });

    it("accepts keys in any order and reads through a transform", () => {
      const schema = z
        .strictObject({ slug: z.string(), id: z.string() })
        .transform(({ id, slug }) => ({ key: `${id}/${slug}` }));
      const compiled = defineRoute(
        route({ pattern: "/a/:id/:slug", paramNames: ["id", "slug"], rules: { input: { params: schema }, who } }),
      );
      expect(compiled.paramNames).toEqual(["id", "slug"]);
    });

    it("names both sides in the error", () => {
      expect(() =>
        defineRoute(route({ rules: { input: { params: z.strictObject({ accountId: z.string() }) }, who } })),
      ).toThrow("egide: GET /accounts/:id: input.params keys (accountId) must match the path parameters (id)");
    });
  });
});
