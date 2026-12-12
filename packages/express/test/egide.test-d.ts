import { MemoryStore, type GuardMethod, type InferInput } from "@egide-js/core";
import type { Request } from "express";
import { describe, expectTypeOf, test } from "vitest";
import { z } from "zod";
import { createEgide, type Egide, type EgideOptions } from "../src/index.js";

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

describe("guard", () => {
  test("returns one typed method per HTTP method", () => {
    const guard = egide.guard({ prefix: "/accounts" });
    expectTypeOf(guard.get).toEqualTypeOf<GuardMethod<User>>();
    expectTypeOf(guard.delete).toEqualTypeOf<GuardMethod<User>>();
    expectTypeOf<keyof typeof guard>().toEqualTypeOf<"get" | "post" | "put" | "patch" | "delete">();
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
