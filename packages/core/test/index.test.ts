import { describe, expect, it } from "vitest";
import * as core from "../src/index.js";

// Pins the runtime public surface: every export added in 0.1 must be listed here on purpose.
describe("@egide-js/core exports", () => {
  it("has no runtime exports before 0.1", () => {
    expect(Object.keys(core)).toEqual([]);
  });
});
