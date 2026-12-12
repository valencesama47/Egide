import { describe, expect, it } from "vitest";
import * as api from "../src/index.js";

// Pins the runtime surface of the entry point: every export must be listed here on purpose.
describe("@egide-js/express exports", () => {
  it("exports the application API", () => {
    expect(Object.keys(api)).toEqual(["createEgide"]);
  });
});
