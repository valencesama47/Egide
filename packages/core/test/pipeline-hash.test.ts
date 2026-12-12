import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import * as hash from "../src/hash.js";
import { resolveCoreOptions } from "../src/options.js";
import { createPipeline } from "../src/pipeline.js";
import { defineRoute } from "../src/route.js";
import { MemoryStore } from "../src/store/memory-store.js";
import { createStoreGuard } from "../src/store/store-guard.js";

vi.mock("../src/hash.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/hash.js")>();
  return { hashActor: vi.fn(original.hashActor), hashIp: vi.fn(original.hashIp) };
});

interface Native {
  user: { id: string } | null;
}

function run(user: { id: string } | null): Promise<unknown> {
  const options = resolveCoreOptions({
    mode: "enforce",
    store: new MemoryStore(),
    hashKey: "0123456789abcdef0123456789abcdef",
    trustProxy: false,
    ipLimit: { max: 100, per: "1m" },
    log: () => undefined,
  });
  const storeGuard = createStoreGuard(options.store, { timeoutMs: 50, onUnavailable: () => undefined });
  const pipeline = createPipeline<Native, { id: string }>({ options, storeGuard, identify: (req) => req.user });
  // Every step that needs a hash runs: both limits, a score read, then input.invalid adds points.
  const route = defineRoute<{ id: string }>({
    method: "POST",
    pattern: "/items",
    paramNames: [],
    rules: { input: { body: z.strictObject({ n: z.number() }) }, who: "public", limit: { max: 100, per: "1m" } },
    handler: () => undefined,
  });
  return pipeline.run({
    native: { user },
    route,
    remoteAddress: "203.0.113.7",
    forwardedFor: undefined,
    params: {},
    query: {},
    readBody: () => Promise.resolve({ kind: "json", value: { n: "x" } }),
  });
}

describe("hashing in the pipeline", () => {
  it("hashes the IP once for an anonymous request", async () => {
    vi.mocked(hash.hashIp).mockClear();

    await run(null);

    expect(hash.hashIp).toHaveBeenCalledTimes(1);
  });

  it("hashes the actor and the IP once each for an identified request", async () => {
    vi.mocked(hash.hashIp).mockClear();
    vi.mocked(hash.hashActor).mockClear();

    await run({ id: "alice" });

    expect(hash.hashActor).toHaveBeenCalledTimes(1);
    expect(hash.hashIp).toHaveBeenCalledTimes(1);
  });
});
