import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveCoreOptions, resolveRateLimit, type CoreOptions } from "../src/options.js";
import type { Store } from "../src/types.js";

const store: Store = {
  hit: () => Promise.resolve({ count: 1, resetMs: 1_000 }),
  addScore: () => Promise.resolve(0),
  getScore: () => Promise.resolve(0),
  isolate: () => Promise.resolve(),
  isIsolated: () => Promise.resolve(false),
};

const valid: CoreOptions = {
  mode: "enforce",
  store,
  hashKey: "k".repeat(32),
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
      `egide: unknown option "${key}", expected one of mode, store, hashKey, trustProxy, storeTimeoutMs, retentionDays, ipLimit, bodyLimit, log`,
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
      // 16 two-byte characters.
      expect(resolveCoreOptions(withOption("hashKey", "\u00e9".repeat(16))).hashKey).toBe("\u00e9".repeat(16));
    });

    it.each([[undefined], [""], ["k".repeat(31)], ["\u00e9".repeat(15) + "k"], [Buffer.alloc(32)]])("refuses %j", (hashKey) => {
      expect(() => resolveCoreOptions(withOption("hashKey", hashKey))).toThrow(
        "egide: hashKey must be a string of at least 32 bytes",
      );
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
