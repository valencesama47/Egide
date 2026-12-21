import { describe, expectTypeOf, test } from "vitest";
import { z } from "zod";
import { defineRoute, type RouteInput } from "../src/adapter.js";
import {
  notFound,
  reply,
  secret,
  type GuardMethod,
  type InferInput,
  type ParamNames,
  type Secret,
  type Who,
} from "../src/index.js";

interface User {
  id: string;
  role: "customer" | "admin";
}

declare const get: GuardMethod<User>;

const params = z.strictObject({ id: z.uuid() });
const query = z.strictObject({ page: z.coerce.number().optional() });
const body = z.strictObject({ label: z.string(), password: secret(z.string()) });

describe("InferInput", () => {
  test("uses the schema outputs", () => {
    expectTypeOf<InferInput<typeof params, typeof query, typeof body>>().toEqualTypeOf<{
      params: { id: string };
      query: { page?: number | undefined };
      body: { label: string; password: Secret<string> };
    }>();
  });

  test("accepts nothing where a schema is missing", () => {
    expectTypeOf<InferInput<undefined, undefined, undefined>>().toEqualTypeOf<{
      params: Record<string, never>;
      query: Record<string, never>;
      body: undefined;
    }>();
  });
});

describe("GuardMethod", () => {
  test("types input from the schemas in who and in the handler", () => {
    get(
      "/:id",
      {
        input: { params, query, body },
        who: ({ input }) => {
          expectTypeOf(input.params.id).toEqualTypeOf<string>();
          expectTypeOf(input.query.page).toEqualTypeOf<number | undefined>();
          expectTypeOf(input.body.password).toEqualTypeOf<Secret<string>>();
          return true;
        },
      },
      ({ input }) => {
        expectTypeOf(input.params).toEqualTypeOf<{ id: string }>();
        expectTypeOf(input.body.label).toEqualTypeOf<string>();
        return input.body.label;
      },
    );
  });

  test("gives empty params and query and an undefined body without schemas", () => {
    get("/", { who: "public" }, ({ input }) => {
      expectTypeOf(input).toEqualTypeOf<InferInput<undefined, undefined, undefined>>();
      return undefined;
    });
  });

  test("gives a non-null user in who and in the handler of a private route", () => {
    get(
      "/",
      {
        who: ({ user }) => {
          expectTypeOf(user).toEqualTypeOf<User>();
          return user.role === "admin";
        },
      },
      ({ user }) => {
        expectTypeOf(user).toEqualTypeOf<User>();
        return user.id;
      },
    );
  });

  test("accepts an async who", () => {
    get("/", { who: async ({ user }) => Promise.resolve(user.role === "admin") }, ({ user }) => {
      expectTypeOf(user).toEqualTypeOf<User>();
      return undefined;
    });
  });

  test("gives a nullable user on a public route", () => {
    get("/", { who: "public" }, ({ user }) => {
      expectTypeOf(user).toEqualTypeOf<User | null>();
      return user?.id;
    });
  });

  test("gives a non-null user on a route open to any identified user", () => {
    get("/", { who: "identified" }, ({ user }) => {
      expectTypeOf(user).toEqualTypeOf<User>();
      return user.id;
    });
  });

  test("types input inside who when input is declared after who", () => {
    get(
      "/:id",
      {
        who: ({ input }) => {
          expectTypeOf(input.params).toEqualTypeOf<{ id: string }>();
          return true;
        },
        input: { params },
      },
      ({ input }) => input.params.id,
    );
    get(
      "/",
      {
        who: ({ input }) => input.body.size > 0,
        input: { body: z.strictObject({ size: z.string().transform((value) => value.length) }) },
      },
      ({ input }) => {
        expectTypeOf(input.body.size).toEqualTypeOf<number>();
        return undefined;
      },
    );
  });

  test("accepts a synchronous handler returning a value", () => {
    get("/", { who: "public" }, () => ({ id: "1" }));
    get("/", { who: "public" }, () => undefined);
  });

  test("accepts a synchronous handler returning reply() or notFound()", () => {
    get("/", { who: "public" }, () => reply({ status: 201, body: { id: "1" } }));
    get("/", { who: "public" }, () => notFound());
  });

  test("accepts an async handler", () => {
    get("/", { who: "public" }, async () => {
      await Promise.resolve();
      return notFound();
    });
  });

  test("gives a nullable user when who may be public at runtime", () => {
    const open = Math.random() > 0.5;
    get("/", { who: open ? "public" : ({ user }) => user.role === "admin" }, ({ user }) => {
      expectTypeOf(user).toEqualTypeOf<User | null>();
    });
  });

  test("gives a nullable user when who may be public or identified at runtime", () => {
    const open = Math.random() > 0.5;
    get("/", { who: open ? "public" : "identified" }, ({ user }) => {
      expectTypeOf(user).toEqualTypeOf<User | null>();
    });
  });

  test("gives a non-null user when who may be identified or a function at runtime", () => {
    const open = Math.random() > 0.5;
    get("/", { who: open ? "identified" : ({ user }) => user.role === "admin" }, ({ user }) => {
      expectTypeOf(user).toEqualTypeOf<User>();
    });
  });

  test("gives a nullable user when who is typed as Who", () => {
    const who: Who<User, InferInput<undefined, undefined, undefined>> = "public";
    get("/", { who }, ({ user }) => {
      expectTypeOf(user).toEqualTypeOf<User | null>();
    });
  });

  test("gives a nullable user with explicit type arguments", () => {
    get<undefined, undefined, typeof body>("/", { input: { body }, who: "public" }, ({ user, input }) => {
      expectTypeOf(user).toEqualTypeOf<User | null>();
      expectTypeOf(input.body.label).toEqualTypeOf<string>();
    });
  });

  test("refuses a route without who", () => {
    // @ts-expect-error who is required
    get("/", { input: { body } }, () => undefined);
  });

  test("refuses a who that does not return a boolean", () => {
    // @ts-expect-error who must return boolean or Promise<boolean>
    get("/", { who: () => "yes" }, () => undefined);
  });

  test("refuses a who string other than public or identified", () => {
    // @ts-expect-error only "public" and "identified" are accepted as strings
    get("/", { who: "anyone" }, () => undefined);
  });

  test("refuses unknown rules", () => {
    // @ts-expect-error limt is not a rule
    get("/", { who: "public", limt: { max: 1, per: "1m" } }, () => undefined);
  });

  test("refuses a limit with an invalid duration", () => {
    // @ts-expect-error per is a Duration
    get("/", { who: "public", limit: { max: 1, per: "1 minute" } }, () => undefined);
  });

  test("refuses a handler that reads an undeclared body", () => {
    get("/", { who: "public" }, ({ input }) => {
      // @ts-expect-error no body schema, so body is undefined
      return input.body.label;
    });
  });
});

describe("defineRoute", () => {
  test("narrows who on isPublic", () => {
    const compiled = defineRoute<User>({ method: "GET", pattern: "/", paramNames: [], rules: {}, handler: {} });
    if (compiled.isPublic) {
      expectTypeOf(compiled.who).toEqualTypeOf<undefined>();
    } else {
      expectTypeOf(compiled.who).parameter(0).toEqualTypeOf<{ user: User; input: RouteInput }>();
    }
    expectTypeOf(compiled.handler).parameter(0).toEqualTypeOf<{ user: User | null; input: RouteInput }>();
  });
});

describe("path parameters without a schema", () => {
  test("names the parameters of a path", () => {
    expectTypeOf<ParamNames<"/groups/:groupId/expenses/:id">>().toEqualTypeOf<"groupId" | "id">();
    expectTypeOf<ParamNames<"/groups/:groupId/">>().toEqualTypeOf<"groupId">();
    expectTypeOf<ParamNames<"/health">>().toBeNever();
    expectTypeOf<ParamNames<"/">>().toBeNever();
    expectTypeOf<ParamNames<string>>().toEqualTypeOf<string>();
  });

  test("keeps only the names that every path of a union has", () => {
    expectTypeOf<ParamNames<"/:groupId/:id" | "/:groupId">>().toEqualTypeOf<"groupId">();
    expectTypeOf<ParamNames<"/:id" | "/all">>().toBeNever();
    const all = Math.random() > 0.5;
    get(all ? "/all" : "/:id", { who: "public" }, ({ input }) => {
      expectTypeOf(input.params).toEqualTypeOf<Record<string, never>>();
    });
    const prefixed = null as unknown as GuardMethod<User, "/g/:gid" | "/h">;
    prefixed("/:id", { who: "public" }, ({ input }) => {
      expectTypeOf(input.params).toEqualTypeOf<Record<"id", string>>();
    });
  });

  test("types each parameter of a literal path as a string, in who and in the handler", () => {
    get(
      "/groups/:groupId/expenses/:id",
      {
        who: ({ input }) => {
          expectTypeOf(input.params).toEqualTypeOf<Record<"groupId" | "id", string>>();
          return true;
        },
      },
      ({ input }) => {
        expectTypeOf(input.params).toEqualTypeOf<Record<"groupId" | "id", string>>();
        // @ts-expect-error not a parameter of this path
        return input.params.other;
      },
    );
  });

  test("keeps no params on a path without parameters", () => {
    get("/health", { who: "public" }, ({ input }) => {
      expectTypeOf(input.params).toEqualTypeOf<Record<string, never>>();
    });
  });

  test("gives string keys to a path typed as string", () => {
    const path = "/:id" as string;
    get(path, { who: "public" }, ({ input }) => {
      expectTypeOf(input.params).toEqualTypeOf<Record<string, string>>();
    });
  });

  test("lets a params schema win over the path", () => {
    get("/:id", { input: { params }, who: "public" }, ({ input }) => {
      expectTypeOf(input.params).toEqualTypeOf<{ id: string }>();
    });
  });

  test("adds the parameters of a literal prefix, and none for a prefix typed as string", () => {
    const prefixed = null as unknown as GuardMethod<User, "/groups/:groupId">;
    prefixed("/:id", { who: "identified" }, ({ input }) => {
      expectTypeOf(input.params).toEqualTypeOf<Record<"id" | "groupId", string>>();
    });
    get("/:id", { who: "identified" }, ({ input }) => {
      expectTypeOf(input.params).toEqualTypeOf<Record<"id", string>>();
    });
  });

  test("keeps explicit type arguments working, with string keys", () => {
    get<undefined, undefined, typeof body>("/:id", { input: { body }, who: "public" }, ({ input }) => {
      expectTypeOf(input.params).toEqualTypeOf<Record<string, string>>();
    });
  });
});
