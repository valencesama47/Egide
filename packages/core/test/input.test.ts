import { describe, expect, it } from "vitest";
import { z } from "zod";
import { validateInput, type InputCheck } from "../src/input.js";
import type { InputSchema } from "../src/schema/infer.js";

const filter: z.ZodType = z.lazy(() =>
  z.union([
    z.strictObject({ op: z.literal("and"), left: filter, right: filter }),
    z.strictObject({ op: z.literal("or"), left: filter, right: filter }),
    z.strictObject({ field: z.string(), eq: z.string() }),
  ]),
);

function nest(leaf: unknown, depth: number): unknown {
  let value = leaf;
  for (let level = 0; level < depth; level++) {
    value = { op: "or", left: value, right: { field: "a", eq: "b" } };
  }
  return value;
}

function validateBody(schema: InputSchema, value: unknown): InputCheck {
  return validateInput(
    { params: undefined, query: undefined, body: schema },
    { params: {}, query: {}, body: { kind: "json", value } },
    [],
  );
}

describe("validateInput on nested unions", () => {
  // When the time doubles with each level, 22 levels take seconds and more levels never end. The
  // invalid value covers the count of unknown keys, the valid one the parser of the oldest Zod allowed.
  it.each([
    ["an invalid value", { field: "a", eq: 1 }, false],
    ["a valid value", { field: "a", eq: "b" }, true],
  ])("checks %s in a time that does not double with each level", (_name, leaf, ok) => {
    const start = performance.now();
    const result = validateBody(filter, nest(leaf, 22));

    expect(result.ok).toBe(ok);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it("counts the unknown keys of the closest option at the bottom", () => {
    const result = validateBody(filter, nest({ field: "a", eq: "b", x: 1, y: 2 }, 3));

    expect(result).toMatchObject({ ok: false, unknownKeys: 2 });
  });
});

describe("validateInput on a recursive schema shared by union options", () => {
  const node = z.strictObject({
    name: z.string().refine((name) => name !== "reserved"),
    get children() {
      return z.array(node);
    },
  });
  const body = z.union([
    z.strictObject({ type: z.literal("a"), root: node }),
    z.strictObject({ type: z.literal("b"), root: node }),
  ]);

  it.each([
    ["a value refused by a check", { name: "reserved", children: [] }],
    ["an undeclared key", { name: "x", children: [], extra: 1 }],
    ["a wrong type below", { name: "x", children: [{ name: { y: 1 }, children: [] }] }],
  ])("refuses %s", (_name, root) => {
    expect(validateBody(body, { type: "b", root }).ok).toBe(false);
  });

  // Parsed with safeParseAsync, this value is accepted.
  it("throws when a check returns a promise", () => {
    const asyncNode = z.strictObject({
      name: z.string().refine((name) => Promise.resolve(name !== "reserved")),
      get children() {
        return z.array(asyncNode);
      },
    });
    const asyncBody = z.union([
      z.strictObject({ type: z.literal("a"), root: asyncNode }),
      z.strictObject({ type: z.literal("b"), root: asyncNode }),
    ]);

    expect(() => validateBody(asyncBody, { type: "b", root: { name: "reserved", children: [] } })).toThrow(
      "egide: an input schema holds an async check or transform",
    );
  });
});

describe("validateInput on path parameters without a schema", () => {
  const schemas = { params: undefined, query: undefined, body: undefined };
  const check = (params: Record<string, unknown>): InputCheck =>
    validateInput(schemas, { params, query: {}, body: { kind: "empty" } }, ["groupId", "id"]);

  it("accepts the path parameters as strings, in a fresh object each time", () => {
    const params = { groupId: "g1", id: "e1" };

    const first = check(params);
    const second = check(params);

    expect(first).toEqual({ ok: true, input: { params: { groupId: "g1", id: "e1" }, query: {}, body: undefined } });
    expect(first.ok && second.ok && first.input.params !== second.input.params && first.input.params !== params).toBe(true);
  });

  it.each([
    ["a missing parameter", { groupId: "g1" }],
    ["a parameter that is not a string", { groupId: "g1", id: 1 }],
    ["an inherited parameter", Object.assign(Object.create({ id: "e1" }) as Record<string, unknown>, { groupId: "g1" })],
  ])("refuses %s", (_case, params) => {
    expect(check(params)).toEqual({ ok: false, issues: [{ path: ["params", "id"], code: "invalid_type" }], issueCount: 1, unknownKeys: 0 });
  });

  it("copies a parameter named __proto__ as a plain own property", () => {
    const params = JSON.parse('{"__proto__":"x"}') as Record<string, unknown>;

    const result = validateInput(schemas, { params, query: {}, body: { kind: "empty" } }, ["__proto__"]);

    expect(result.ok).toBe(true);
    const copied = result.ok ? result.input.params : {};
    expect(Object.getOwnPropertyDescriptor(copied, "__proto__")?.value).toBe("x");
    expect(Object.getPrototypeOf(copied)).toBe(Object.prototype);
  });

  it("reads each parameter once", () => {
    let reads = 0;
    const params = Object.defineProperty({ groupId: "g1" }, "id", {
      enumerable: true,
      get: () => (reads++ === 0 ? "e1" : 1),
    }) as Record<string, unknown>;

    expect(check(params)).toEqual({ ok: true, input: { params: { groupId: "g1", id: "e1" }, query: {}, body: undefined } });
    expect(reads).toBe(1);
  });

  it("refuses and counts a key that is not a path parameter", () => {
    expect(check({ groupId: "g1", id: "e1", isAdmin: "true" })).toEqual({
      ok: false,
      issues: [{ path: ["params"], code: "unrecognized_keys" }],
      issueCount: 1,
      unknownKeys: 1,
    });
  });

  it("still accepts no params at all when the path has none", () => {
    const result = validateInput(schemas, { params: { id: "e1" }, query: {}, body: { kind: "empty" } }, []);

    expect(result).toMatchObject({ ok: false, issues: [{ path: ["params"], code: "unrecognized_keys" }] });
  });
});
