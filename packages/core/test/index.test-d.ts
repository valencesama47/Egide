import { expectTypeOf, test } from "vitest";
import type * as core from "../src/index.js";

test("has no type exports before 0.1", () => {
  expectTypeOf<keyof typeof core>().toEqualTypeOf<never>();
});
