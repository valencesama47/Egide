import { describe, expect, it } from "vitest";
import { z } from "zod";
import * as zm from "zod/mini";
import { assertStrictSchema, topLevelKeys } from "../src/schema/strict-check.js";
import { secret } from "../src/secret.js";

const strict = <T extends z.ZodRawShape>(shape: T) => z.strictObject(shape);

interface Category {
  name: string;
  children: Category[];
}

const category: z.ZodType<Category> = z.strictObject({
  name: z.string(),
  get children() {
    return z.array(category);
  },
});

// Zod 3 schemas keep their definition in _def and have no _zod.
const zod3Like: unknown = { _def: { typeName: "ZodString" } };

const linkedList: z.ZodType = z.lazy(() => z.strictObject({ value: z.number(), next: linkedList.optional() }));

describe("assertStrictSchema", () => {
  describe("accepts", () => {
    it.each([
      ["string", z.string()],
      ["string format", z.uuid()],
      ["refined string", z.string().refine((value) => value !== "")],
      ["branded string", z.string().brand("Id")],
      ["number", z.number()],
      ["integer", z.int()],
      ["coerced number", z.coerce.number()],
      ["bigint", z.bigint()],
      ["boolean", z.boolean()],
      ["stringbool", z.stringbool()],
      ["date", z.date()],
      ["iso date string", z.iso.date()],
      ["enum", z.enum(["a", "b"])],
      ["literal", z.literal("a")],
      ["nan", z.nan()],
      ["null", z.null()],
      ["undefined", z.undefined()],
      ["void", z.void()],
      ["never", z.never()],
      ["template literal", z.templateLiteral(["id-", z.number()])],
      ["array", z.array(z.string())],
      ["tuple", z.tuple([z.string(), z.number()])],
      ["tuple with rest", z.tuple([z.string()], z.number())],
      ["union", z.union([z.string(), z.number()])],
      [
        "discriminated union",
        z.discriminatedUnion("kind", [strict({ kind: z.literal("a") }), strict({ kind: z.literal("b"), n: z.number() })]),
      ],
      ["intersection", z.intersection(strict({ a: z.string() }), strict({ b: z.string() }))],
      ["optional", z.string().optional()],
      ["nullable", z.string().nullable()],
      ["nullish", z.string().nullish()],
      ["default", z.string().default("a")],
      ["prefault", z.string().prefault("a")],
      ["readonly", z.array(z.string()).readonly()],
      ["transform after a schema", z.string().transform((value) => value.length)],
      ["pipe", z.string().pipe(z.coerce.number())],
      ["preprocess", z.preprocess((value) => value, z.string())],
      ["secret", secret(z.string())],
      ["strict object", strict({ a: z.string() })],
      ["object.strict()", z.object({ a: z.string() }).strict()],
      ["strict object, extended", strict({ a: z.string() }).extend({ b: z.number() })],
      ["strict object, partial", strict({ a: z.string() }).partial()],
      ["strict object, required", strict({ a: z.string().optional() }).required()],
      ["strict object, picked", strict({ a: z.string(), b: z.string() }).pick({ a: true })],
      ["nested strict objects", strict({ address: strict({ street: z.string() }), tags: z.array(strict({ id: z.int() })) })],
      ["recursive object through a getter", category],
      ["recursive lazy", linkedList],
      ["zod/mini strict object", zm.strictObject({ a: zm.string() })],
    ])("%s", (_name, schema) => {
      expect(() => {
        assertStrictSchema(schema, "body");
      }).not.toThrow();
    });

    it("xor", () => {
      expect(() => {
        assertStrictSchema(z.xor([z.string(), z.number()]), "body");
      }).not.toThrow();
    });

    it("codec", () => {
      expect(() => {
        assertStrictSchema(z.codec(z.string(), z.number(), { decode: Number, encode: String }), "body");
      }).not.toThrow();
    });

    it("exact optional", () => {
      expect(() => {
        assertStrictSchema(strict({ a: z.string().exactOptional() }), "body");
      }).not.toThrow();
    });

    it("accepts a schema reused in several places", () => {
      const address = strict({ street: z.string() });
      const miniAddress = zm.strictObject({ street: zm.string() });
      expect(() => {
        assertStrictSchema(strict({ home: address, work: address }), "body");
        assertStrictSchema(zm.strictObject({ home: miniAddress, work: miniAddress }), "body");
      }).not.toThrow();
    });
  });

  describe("refuses", () => {
    it.each([
      ["z.object", z.object({ a: z.string() }), "body must be a z.strictObject"],
      ["z.looseObject", z.looseObject({ a: z.string() }), "body must be a z.strictObject"],
      ["object.loose()", z.object({ a: z.string() }).loose(), "body must be a z.strictObject"],
      ["object.catchall()", strict({ a: z.string() }).catchall(z.string()), "body must be a z.strictObject"],
      ["strict object, then strip()", strict({ a: z.string() }).strip(), "body must be a z.strictObject"],
      ["zod/mini z.object", zm.object({ a: zm.string() }), "body must be a z.strictObject"],
      ["z.record", z.record(z.string(), z.string()), "body is a z.record"],
      ["z.partialRecord", z.partialRecord(z.enum(["a"]), z.string()), "body is a z.record"],
      ["z.json", z.json(), "body is a z.record"],
      ["z.map", z.map(z.string(), z.string()), "body is a z.map"],
      ["z.set", z.set(z.string()), "body is a z.set"],
      ["z.any", z.any(), "body is z.any"],
      ["z.unknown", z.unknown(), "body is z.unknown"],
      ["z.custom", z.custom<string>((value) => typeof value === "string"), "body is z.custom or z.instanceof"],
      ["z.instanceof", z.instanceof(Date), "body is z.custom or z.instanceof"],
      ["bare z.transform", z.transform((value) => value), "body is a bare z.transform"],
      [
        "transform piped into a transform",
        z.transform((value) => value).pipe(z.transform((value) => value)),
        "body pipes a transform into a transform",
      ],
      ["z.file", z.file(), "body is z.file"],
      ["z.symbol", z.symbol(), "body is z.symbol"],
      ["z.promise", z.promise(z.string()), "body is z.promise"],
      ["z.success", z.success(z.string()), "body is z.success"],
      [".catch() with a constant", strict({ a: z.string() }).catch({ a: "" }), "body uses .catch()"],
      [
        ".catch() returning the raw input",
        strict({ a: z.string() }).catch((ctx) => ctx.value as { a: string }),
        "body uses .catch(), which hides invalid input: use .optional() or .default()",
      ],
      ["a Zod 3 style schema", zod3Like, "body is not a Zod 4 schema"],
      ["a plain value", "string", "body is not a Zod 4 schema"],
      ["null", null, "body is not a Zod 4 schema"],
      ["a def without a type", { _zod: { def: {} } }, "body is not a Zod 4 schema"],
      ["an unknown def type", { _zod: { def: { type: "matrix" } } }, 'body uses the Zod type "matrix"'],
    ])("%s", (_name, schema, message) => {
      expect(() => {
        assertStrictSchema(schema, "body");
      }).toThrow(`egide: ${message}`);
    });

    it("z.function", () => {
      expect(() => {
        assertStrictSchema(z.function(), "body");
      }).toThrow("egide: body is z.function, which JSON input never produces");
    });

    it("a recursive zod/mini schema", () => {
      const list = zm.strictObject({
        items: zm.array(zm.string()),
        get next() {
          return zm.optional(list);
        },
      });
      const tree: z.core.$ZodType = zm.lazy(() => zm.union([zm.strictObject({ left: tree, right: tree }), zm.string()]));
      const mixed: z.core.$ZodType = z.lazy(() => zm.union([z.strictObject({ child: mixed }), z.string()]));

      for (const schema of [list, tree, mixed]) {
        expect(() => {
          assertStrictSchema(schema, "body");
        }).toThrow("egide: body uses zod/mini in a recursive schema, which a small nested input can block: use zod instead");
      }
    });

    it.each([
      ["an async refine", z.string().refine(async () => Promise.resolve(true)), "body.a uses an async refine"],
      ["an async transform", z.string().transform(async (value) => Promise.resolve(value)), "body.a uses an async transform"],
      ["an async preprocess", z.preprocess(async (value) => Promise.resolve(value), z.string()), "body.a uses an async transform"],
    ])("%s", (_name, schema, message) => {
      expect(() => {
        assertStrictSchema(strict({ a: schema }), "body");
      }).toThrow(`egide: ${message}, which Egide does not support: do the check in who or in the handler`);
    });

    it("names the location of a nested problem", () => {
      const schema = strict({ address: strict({ street: z.object({ line: z.string() }) }) });
      expect(() => {
        assertStrictSchema(schema, "body");
      }).toThrow("egide: body.address.street must be a z.strictObject, so that unknown keys are refused");
    });

    it.each([
      ["array items", strict({ tags: z.array(z.any()) }), "body.tags[] is z.any"],
      ["tuple items", strict({ pair: z.tuple([z.string(), z.any()]) }), "body.pair[1] is z.any"],
      ["tuple rest", strict({ pair: z.tuple([z.string()], z.any()) }), "body.pair[] is z.any"],
      ["a key that is not an identifier", strict({ "first-name": z.any() }), 'body["first-name"] is z.any'],
      ["a union option", strict({ id: z.union([z.string(), z.any()]) }), "body.id is z.any"],
      ["an intersection side", z.intersection(strict({}), z.object({})), "body must be a z.strictObject"],
      ["an optional inner type", strict({ a: z.any().optional() }), "body.a is z.any"],
      ["a field with .catch()", strict({ role: z.enum(["user"]).catch("user") }), "body.role uses .catch()"],
      ["a pipe input", z.unknown().transform((value) => value), "body is z.unknown"],
      ["a pipe output", z.string().pipe(z.any()), "body is z.any"],
      ["a preprocess target", z.preprocess((value) => value, z.object({})), "body must be a z.strictObject"],
      ["a lazy target", z.lazy(() => z.any()), "body is z.any"],
      ["a recursive branch", z.lazy(() => strict({ next: z.record(z.string(), z.string()) })), "body.next is a z.record"],
    ])("in %s", (_name, schema, message) => {
      expect(() => {
        assertStrictSchema(schema, "body");
      }).toThrow(`egide: ${message}`);
    });

    it("checks the lazy schema Zod caches, not a new getter result", () => {
      let calls = 0;
      const schema = z.lazy(() => {
        calls += 1;
        return calls === 1 ? strict({ a: z.string() }) : z.looseObject({ a: z.string() });
      });
      expect(schema.safeParse({ a: "x", isAdmin: true }).success).toBe(false);
      expect(() => {
        assertStrictSchema(schema, "body");
      }).not.toThrow();
      expect(calls).toBe(1);
    });

    it("accepts a deep but finite schema", () => {
      let schema: z.ZodType = z.string();
      for (let level = 0; level < 15; level++) {
        schema = strict({ child: schema.optional() });
      }
      expect(() => {
        assertStrictSchema(schema, "body");
      }).not.toThrow();
    });

    it("stops a schema that recurses without a shared z.lazy", () => {
      const node = (): z.ZodType => z.lazy(() => strict({ children: z.array(node()) }));
      expect(() => {
        assertStrictSchema(node(), "body");
      }).toThrow("egide: body is too deep or recursive without a shared z.lazy");
    });

    it("prefixes the route id when given", () => {
      expect(() => {
        assertStrictSchema(z.any(), "body", "POST /accounts");
      }).toThrow("egide: POST /accounts: body is z.any");
    });

    it("lets an error thrown by user code through unchanged", () => {
      const failure = new Error("getter failed");
      const schema = z.lazy(() => {
        throw failure;
      });
      expect(() => {
        assertStrictSchema(schema, "body");
      }).toThrow(failure);
    });
  });

  describe("params and query", () => {
    it.each(["params", "query"] as const)("accepts a strict object for %s", (slot) => {
      expect(() => {
        assertStrictSchema(strict({ id: z.string() }), slot);
      }).not.toThrow();
    });

    it("accepts a strict object followed by a transform", () => {
      const schema = strict({ page: z.coerce.number() }).transform(({ page }) => ({ offset: page * 10 }));
      expect(() => {
        assertStrictSchema(schema, "query");
      }).not.toThrow();
    });

    it.each([
      ["a string", z.string()],
      ["an optional object", strict({ a: z.string() }).optional()],
      ["an object with a default", strict({ a: z.string() }).default({ a: "" })],
      ["a union of objects", z.union([strict({ a: z.string() }), strict({ b: z.string() })])],
      ["an intersection of objects", z.intersection(strict({ a: z.string() }), strict({ b: z.string() }))],
      ["a lazy object", z.lazy(() => strict({ a: z.string() }))],
      ["a preprocessed object", z.preprocess((value) => value, strict({ a: z.string() }))],
    ])("refuses %s at the top level", (_name, schema) => {
      expect(() => {
        assertStrictSchema(schema, "query");
      }).toThrow("egide: query must be a z.strictObject at the top level");
    });

    it("still refuses a non-strict top-level object", () => {
      expect(() => {
        assertStrictSchema(z.object({ id: z.string() }), "params");
      }).toThrow("egide: params must be a z.strictObject, so that unknown keys are refused");
    });

    it("refuses a value that is not a Zod 4 schema", () => {
      expect(() => {
        assertStrictSchema(undefined, "params");
      }).toThrow("egide: params is not a Zod 4 schema");
    });
  });
});

describe("topLevelKeys", () => {
  it("lists the keys of the top-level object", () => {
    expect(topLevelKeys(strict({ id: z.string(), slug: z.string() }), "params")).toEqual(["id", "slug"]);
  });

  it("reads through a pipe", () => {
    const schema = strict({ id: z.string() }).transform(({ id }) => id);
    expect(topLevelKeys(schema, "params")).toEqual(["id"]);
  });
});
