import { describe, expect, it } from "vitest";
import * as adapter from "../src/adapter.js";
import * as core from "../src/index.js";

// Pins the runtime surface of each entry point: every export must be listed here on purpose.
describe("@egide-js/core exports", () => {
  it("exports the application API", () => {
    expect(Object.keys(core).toSorted()).toEqual(["MemoryStore", "notFound", "reply", "secret"]);
  });
});

describe("@egide-js/core/adapter exports", () => {
  it("exports the helpers adapters need", () => {
    expect(Object.keys(adapter).toSorted()).toEqual([
      "assertStrictSchema",
      "createJsonLogger",
      "createPipeline",
      "createSafeLog",
      "createStoreGuard",
      "defineRoute",
      "errorOutcome",
      "hashActor",
      "hashIp",
      "ipRateKey",
      "notFoundOutcome",
      "parseDuration",
      "parseTrustProxy",
      "readReply",
      "resolveClientIp",
      "resolveCoreOptions",
      "resolveRateLimit",
    ]);
  });
});
