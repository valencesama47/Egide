import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveCoreOptions, resolveRateLimit, resolveRouteLimit, type CoreOptions } from "../src/options.js";
import type { Store } from "../src/types.js";

const store: Store = {
  hit: () => Promise.resolve({ allowed: true, retryAfterMs: 0 }),
  addScore: () => Promise.resolve(0),
  getScore: () => Promise.resolve(0),
  isolate: () => Promise.resolve(),
  isIsolated: () => Promise.resolve(false),
};

const valid: CoreOptions = {
  mode: "enforce",
  store,
  hashKey: "0123456789abcdef0123456789abcdef",
  trustProxy: false,
};

function withOption(key: string, value: unknown): CoreOptions {
  return { ...valid, [key]: value };
}

describe("resolveCoreOptions", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("fills in the defaults", () => {
    const resolved = resolveCoreOptions(valid);
    expect(resolved).toMatchObject({
      mode: "enforce",
      store,
      hashKey: valid.hashKey,
      trustProxy: { kind: "none" },
      storeTimeoutMs: 50,
      retentionDays: 30,
      ipLimit: undefined,
      bodyLimit: 102_400,
    });
  });

  it("defaults log to one JSON line on stdout", () => {
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    resolveCoreOptions(valid).log({ type: "store.unavailable", at: "2026-12-11T10:00:00.000Z" });
    expect(write).toHaveBeenCalledOnce();
  });

  it("keeps explicit values", () => {
    const log = vi.fn();
    const resolved = resolveCoreOptions({
      ...valid,
      mode: "observe",
      trustProxy: ["10.0.0.0/8"],
      storeTimeoutMs: 20,
      retentionDays: 7,
      ipLimit: { max: 300, per: "1m" },
      bodyLimit: 1_024,
      log,
    });
    expect(resolved).toMatchObject({
      mode: "observe",
      trustProxy: { kind: "list" },
      storeTimeoutMs: 20,
      retentionDays: 7,
      ipLimit: { max: 300, windowMs: 60_000 },
      bodyLimit: 1_024,
      log,
    });
  });

  it("accepts the options an adapter names as its own", () => {
    const options = { ...valid, identify: () => null };
    expect(resolveCoreOptions(options, ["identify"]).mode).toBe("enforce");
  });

  it.each([
    ["ipLimits", { max: 300, per: "1m" }],
    ["identify", () => null],
    ["ipLimits", undefined],
  ])("refuses the unknown option %s", (key, value) => {
    expect(() => resolveCoreOptions(withOption(key, value))).toThrow(
      `egide: unknown option "${key}", expected one of mode, store, hashKey, trustProxy, storeTimeoutMs, retentionDays, ipLimit, bodyLimit, log, mapError`,
    );
  });

  it.each([[undefined], [null], ["options"]])("refuses %j as options", (options) => {
    expect(() => resolveCoreOptions(options as unknown as CoreOptions)).toThrow("egide: options must be an object");
  });

  it.each([[undefined], ["block"], ["Enforce"]])("refuses the mode %j", (mode) => {
    expect(() => resolveCoreOptions(withOption("mode", mode))).toThrow('egide: mode must be "observe" or "enforce"');
  });

  it.each([[undefined], [{}], [{ ...store, isIsolated: undefined }]])("refuses an incomplete store", (value) => {
    expect(() => resolveCoreOptions(withOption("store", value))).toThrow(
      "egide: store must implement hit, addScore, getScore, isolate, isIsolated",
    );
  });

  describe("hashKey", () => {
    it("accepts 32 bytes made of fewer characters", () => {
      // 16 distinct two-byte characters.
      const hashKey = "\u00e0\u00e2\u00e4\u00e7\u00e8\u00e9\u00ea\u00eb\u00ee\u00ef\u00f4\u00f6\u00f9\u00fb\u00fc\u0153";
      expect(resolveCoreOptions(withOption("hashKey", hashKey)).hashKey).toBe(hashKey);
    });

    it("accepts a key with exactly 10 distinct characters", () => {
      const hashKey = "0123456789".repeat(4);
      expect(resolveCoreOptions(withOption("hashKey", hashKey)).hashKey).toBe(hashKey);
    });

    it.each([[undefined], [""], ["k".repeat(31)], ["\u00e9".repeat(15) + "k"], [Buffer.alloc(32)]])("refuses %j", (hashKey) => {
      expect(() => resolveCoreOptions(withOption("hashKey", hashKey))).toThrow(
        "egide: hashKey must be a string of at least 32 bytes",
      );
    });

    it.each([["k".repeat(32)], ["\u00e9".repeat(16)], ["012345678".repeat(4)], ["abababababababababababababababab"], ["\u{1F600}\u{1F601}".repeat(4)]])(
      "refuses %j, which has fewer than 10 distinct characters",
      (hashKey) => {
        expect(() => resolveCoreOptions(withOption("hashKey", hashKey))).toThrow(
          "egide: hashKey has fewer than 10 distinct characters, generate one with: openssl rand -hex 32",
        );
      },
    );

    it.each([
      ["change-me-with-at-least-32-bytes", "change"],
      ["EXAMPLE_KEY_0123456789_ABCDEFGHIJ", "example"],
      ["<placeholder for a 32 byte key 0-9>", "placeholder"],
      ["replace this with 32 random bytes", "replace"],
      ["my super Secret hash key 1234567890", "secret"],
      ["default-hash-key-0123456789-abcdef", "default"],
    ])("refuses %j, which contains a placeholder word", (hashKey, word) => {
      expect(() => resolveCoreOptions(withOption("hashKey", hashKey))).toThrow(
        `egide: hashKey contains the placeholder word "${word}", generate one with: openssl rand -hex 32`,
      );
    });

    it("never quotes the key in its errors", () => {
      for (const hashKey of ["k".repeat(32), "change-me-with-at-least-32-bytes"]) {
        expect(() => resolveCoreOptions(withOption("hashKey", hashKey))).toThrow(
          expect.objectContaining({ message: expect.not.stringContaining(hashKey) as string }) as Error,
        );
      }
    });
  });

  it("requires trustProxy", () => {
    const withoutTrustProxy: Partial<CoreOptions> = { ...valid };
    delete withoutTrustProxy.trustProxy;
    expect(() => resolveCoreOptions(withoutTrustProxy as CoreOptions)).toThrow("egide: trustProxy is required");
  });

  it.each(["storeTimeoutMs", "retentionDays", "bodyLimit"])("refuses a %s that is not a positive integer", (key) => {
    for (const value of [0, -1, 1.5, Number.NaN, Infinity, "50", null]) {
      expect(() => resolveCoreOptions(withOption(key, value))).toThrow(`egide: ${key} must be a positive integer`);
    }
  });

  it.each([
    ["storeTimeoutMs", 10_000],
    ["retentionDays", 3_650],
    ["bodyLimit", 104_857_600],
  ])("accepts %s up to %i and refuses more", (key, max) => {
    expect(resolveCoreOptions(withOption(key, max))).toMatchObject({ [key]: max });
    expect(() => resolveCoreOptions(withOption(key, max + 1))).toThrow(`egide: ${key} must be at most ${String(max)}`);
  });

  it("validates ipLimit", () => {
    expect(() => resolveCoreOptions(withOption("ipLimit", { max: 0, per: "1m" }))).toThrow(
      "egide: ipLimit.max must be a positive integer",
    );
    expect(() => resolveCoreOptions(withOption("ipLimit", { max: 10, per: "0s" }))).toThrow(
      "egide: ipLimit.per must be a duration greater than 0",
    );
  });

  it("refuses a log that is not a function", () => {
    expect(() => resolveCoreOptions(withOption("log", "stdout"))).toThrow("egide: log must be a function");
  });

  it("keeps mapError, and refuses one that is not a function", () => {
    const mapError = (): undefined => undefined;
    expect(resolveCoreOptions(withOption("mapError", mapError)).mapError).toBe(mapError);
    expect(resolveCoreOptions(valid).mapError).toBeUndefined();
    expect(() => resolveCoreOptions(withOption("mapError", { 409: "conflict" }))).toThrow(
      "egide: mapError must be a function",
    );
  });
});

describe("resolveRouteLimit", () => {
  it("defaults onStoreFailure to allow", () => {
    expect(resolveRouteLimit({ max: 5, per: "15m" }, "limit")).toEqual({
      max: 5,
      windowMs: 900_000,
      onStoreFailure: "allow",
    });
  });

  it.each([["allow"], ["refuse"]])("accepts onStoreFailure %j", (onStoreFailure) => {
    expect(resolveRouteLimit({ max: 5, per: "15m", onStoreFailure }, "limit")).toMatchObject({ onStoreFailure });
  });

  it.each([["deny"], [true], [null], [""]])("refuses onStoreFailure %j", (onStoreFailure) => {
    expect(() => resolveRouteLimit({ max: 5, per: "15m", onStoreFailure }, "limit")).toThrow(
      'egide: limit.onStoreFailure must be "allow" or "refuse"',
    );
  });

  it("refuses the option on ipLimit, which covers every route", () => {
    expect(() => resolveRateLimit({ max: 5, per: "15m", onStoreFailure: "refuse" }, "ipLimit")).toThrow(
      'egide: ipLimit has an unknown key "onStoreFailure", expected max and per',
    );
  });
});

describe("resolveRateLimit", () => {
  it("converts per to a window in milliseconds", () => {
    expect(resolveRateLimit({ max: 60, per: "30s" }, "limit")).toEqual({ max: 60, windowMs: 30_000 });
  });

  it.each([[undefined], [null], [60]])("refuses %j", (value) => {
    expect(() => resolveRateLimit(value, "limit")).toThrow("egide: limit must be an object with max and per");
  });

  it("refuses an unknown key", () => {
    expect(() => resolveRateLimit({ max: 60, per: "1m", burst: 10 }, "ipLimit")).toThrow(
      'egide: ipLimit has an unknown key "burst", expected max and per',
    );
  });

  it.each([[undefined], [1.5], [-3], ["60"]])("refuses the max %j", (max) => {
    expect(() => resolveRateLimit({ max, per: "1m" }, "limit")).toThrow("egide: limit.max must be a positive integer");
  });
});
