import { MemoryStore, type GuardMethod, type InferInput } from "@egide-js/core";
import express, { type ErrorRequestHandler, type Request, type RequestHandler, type Response, type Router } from "express";
import { describe, expectTypeOf, test } from "vitest";
import { z } from "zod";
import { createEgide, type Egide, type EgideOptions, type Guard } from "../src/index.js";

interface User {
  id: string;
  role: "customer" | "admin";
}

const base = { mode: "enforce", store: new MemoryStore(), hashKey: "", trustProxy: false } as const;
const params = z.strictObject({ id: z.uuid() });

declare const egide: Egide<User>;

describe("createEgide", () => {
  test("infers the user type from identify", () => {
    const inferred = createEgide({
      ...base,
      identify: (req) => {
        expectTypeOf(req).toEqualTypeOf<Request>();
        return Promise.resolve<User | null>(null);
      },
    });
    expectTypeOf(inferred).toEqualTypeOf<Egide<User>>();
  });

  test("requires identify, mode and trustProxy", () => {
    expectTypeOf<Omit<EgideOptions<User>, "identify">>().not.toExtend<EgideOptions<User>>();
    expectTypeOf<Omit<EgideOptions<User>, "mode">>().not.toExtend<EgideOptions<User>>();
    expectTypeOf<Omit<EgideOptions<User>, "trustProxy">>().not.toExtend<EgideOptions<User>>();
  });

  test("requires a string id on the user", () => {
    // @ts-expect-error id must be a string
    createEgide({ ...base, identify: () => ({ id: 1 }) });
  });
});

describe("allowUnguarded", () => {
  test("is an optional list of strings", () => {
    expectTypeOf<EgideOptions<User>["allowUnguarded"]>().toEqualTypeOf<readonly string[] | undefined>();
    // @ts-expect-error a single string is not a list
    createEgide<User>({ ...base, identify: () => null, allowUnguarded: "GET /health" });
  });
});

describe("unguarded", () => {
  test("returns the type it was given", () => {
    expectTypeOf(egide.unguarded(express.Router())).toEqualTypeOf<Router>();
    expectTypeOf<RequestHandler<{ id: string }>>().toEqualTypeOf(
      egide.unguarded((() => undefined) as RequestHandler<{ id: string }>),
    );
    expectTypeOf(egide.unguarded((() => undefined) as ErrorRequestHandler)).toEqualTypeOf<ErrorRequestHandler>();
  });

  test("types the parameters of an inline handler", () => {
    egide.unguarded((req, res) => {
      expectTypeOf(req).toEqualTypeOf<Request>();
      expectTypeOf(res).toExtend<Response>();
    });
  });

  test("is accepted in place where Express takes a handler", () => {
    express().get(
      "/docs/:page",
      egide.unguarded((req, res) => {
        expectTypeOf(req).not.toBeAny();
        res.send(req.params.page);
      }),
    );
  });

  test("refuses what is not a function", () => {
    // @ts-expect-error a path is not a handler
    egide.unguarded("/admin");
  });
});

describe("guard", () => {
  test("returns one typed method per HTTP method", () => {
    const guard = egide.guard({ prefix: "/accounts" });
    expectTypeOf(guard.get).toEqualTypeOf<GuardMethod<User, "/accounts">>();
    expectTypeOf(guard.delete).toEqualTypeOf<GuardMethod<User, "/accounts">>();
    expectTypeOf<keyof typeof guard>().toEqualTypeOf<"get" | "post" | "put" | "patch" | "delete">();
  });

  test("types the parameters of the prefix and of the path without a schema", () => {
    egide.guard({ prefix: "/groups/:groupId" }).get("/expenses/:id", { who: "identified" }, ({ input }) => {
      expectTypeOf(input.params).toEqualTypeOf<Record<"id" | "groupId", string>>();
    });
  });

  test("types only the parameters of the path through a Guard<U> annotation", () => {
    const expenses: Guard<User> = egide.guard({ prefix: "/groups/:groupId" });
    expenses.get("/expenses/:id", { who: "identified" }, ({ input }) => {
      expectTypeOf(input.params).toEqualTypeOf<Record<"id", string>>();
    });
  });

  test("types user and input in who and in the handler", () => {
    egide.guard().get(
      "/:id",
      {
        input: { params },
        who: ({ user, input }) => {
          expectTypeOf(user).toEqualTypeOf<User>();
          expectTypeOf(input).toEqualTypeOf<InferInput<typeof params, undefined, undefined>>();
          return user.role === "admin";
        },
      },
      ({ user, input }) => {
        expectTypeOf(user).toEqualTypeOf<User>();
        return input.params.id;
      },
    );
  });

  test("gives a nullable user on a public route", () => {
    egide.guard().get("/", { who: "public" }, ({ user }) => {
      expectTypeOf(user).toEqualTypeOf<User | null>();
    });
  });

  test("refuses a route without who", () => {
    // @ts-expect-error who is required
    egide.guard().get("/", {}, () => undefined);
  });
});
