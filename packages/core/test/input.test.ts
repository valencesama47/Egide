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
