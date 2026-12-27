import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryStore } from "../src/store/memory-store.js";
import { createStoreGuard, type StoreGuardOptions } from "../src/store/store-guard.js";
import type { Store } from "../src/types.js";

type Hit = Awaited<ReturnType<Store["hit"]>>;

/** A store whose calls each take `delayMs` of fake time; `fail` makes them reject instead. */
function slowStore(delayMs: number): Store & { fail: boolean } {
  const settle = <T>(value: T): Promise<T> =>
    new Promise((resolve, reject) => {
      setTimeout(() => {
        if (store.fail) {
          reject(new Error("store down"));
        } else {
          resolve(value);
        }
      }, delayMs);
    });
  const store = {
    fail: false,
    hit: (): Promise<Hit> => settle({ allowed: true, retryAfterMs: 0 }),
    addScore: (_actor: string, points: number): Promise<number> => settle(points),
    getScore: (): Promise<number> => settle(7),
    isolate: (): Promise<void> => settle(undefined),
    isIsolated: (): Promise<boolean> => settle(true),
  };
  return store;
}

function guardOptions(overrides: Partial<StoreGuardOptions> = {}): StoreGuardOptions {
  return { timeoutMs: 50, onUnavailable: vi.fn<() => void>(), now: () => Date.now(), ...overrides };
}

/** Runs a store call to completion under fake timers. */
async function settle<T>(promise: Promise<T>): Promise<T> {
  await vi.runAllTimersAsync();
  return promise;
}

describe("createStoreGuard", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe("options", () => {
    it.each([[0], [-1], [1.5], [Number.NaN], ["50"]])("refuses the timeoutMs %j", (timeoutMs) => {
      expect(() => createStoreGuard(slowStore(1), guardOptions({ timeoutMs: timeoutMs as number }))).toThrow(
        "egide: timeoutMs must be a positive integer",
      );
    });

    it("refuses a timeoutMs above 10 s", () => {
      expect(() => createStoreGuard(slowStore(1), guardOptions({ timeoutMs: 10_000 }))).not.toThrow();
      expect(() => createStoreGuard(slowStore(1), guardOptions({ timeoutMs: 10_001 }))).toThrow(
        "egide: timeoutMs must be at most 10000",
      );
    });

    it("refuses options that are not an object", () => {
      expect(() => createStoreGuard(slowStore(1), null as unknown as StoreGuardOptions)).toThrow(
        "egide: store guard options must be an object",
      );
    });

    it("requires onUnavailable", () => {
      const options = guardOptions({ onUnavailable: undefined as unknown as () => void });
      expect(() => createStoreGuard(slowStore(1), options)).toThrow("egide: onUnavailable must be a function");
    });

    it("refuses a clock that is not a function", () => {
      const options = guardOptions({ now: "now" as unknown as () => number });
      expect(() => createStoreGuard(slowStore(1), options)).toThrow("egide: now must be a function");
    });

    it.each([[null], [{}], [{ ...slowStore(1), hit: 1 }]])("refuses an incomplete store", (store) => {
      expect(() => createStoreGuard(store as unknown as Store, guardOptions())).toThrow(
        "egide: store must implement hit, addScore, getScore, isolate, isIsolated",
      );
    });

    it("defaults to a monotonic clock", async () => {
      const { timeoutMs, onUnavailable } = guardOptions();
      const requestStore = createStoreGuard(slowStore(10), { timeoutMs, onUnavailable }).forRequest();
      await expect(settle(requestStore.getScore("actor", 1_000))).resolves.toEqual({ ok: true, value: 7 });
    });
  });

  it("passes every call through to the store", async () => {
    const requestStore = createStoreGuard(slowStore(5), guardOptions()).forRequest();
    await expect(settle(requestStore.hit("ip:a", 5, 1_000))).resolves.toEqual({ ok: true, value: { allowed: true, retryAfterMs: 0 } });
    await expect(settle(requestStore.addScore("actor", 5, 1_000, 1_000))).resolves.toEqual({ ok: true, value: 5 });
    await expect(settle(requestStore.getScore("actor", 1_000))).resolves.toEqual({ ok: true, value: 7 });
    await expect(settle(requestStore.isolate("actor", 1_000))).resolves.toEqual({ ok: true, value: undefined });
    await expect(settle(requestStore.isIsolated("actor"))).resolves.toEqual({ ok: true, value: true });
  });

  describe("request budget", () => {
    it("shares one budget across sequential calls", async () => {
      const onUnavailable = vi.fn<() => void>();
      const guard = createStoreGuard(slowStore(30), guardOptions({ onUnavailable }));
      const requestStore = guard.forRequest();
      await expect(settle(requestStore.hit("ip:a", 5, 1_000))).resolves.toMatchObject({ ok: true });
      const second = requestStore.getScore("actor", 1_000);
      await vi.advanceTimersByTimeAsync(20);
      await expect(second).resolves.toEqual({ ok: false });
      // 20 ms is less than half the budget: the timeout says nothing about the store.
      expect(onUnavailable).not.toHaveBeenCalled();
      await expect(settle(guard.forRequest().hit("ip:a", 5, 1_000))).resolves.toMatchObject({ ok: true });
    });

    it("fails a call at once when the budget is spent", async () => {
      const store = slowStore(100);
      const hit = vi.spyOn(store, "hit");
      const requestStore = createStoreGuard(store, guardOptions()).forRequest();
      await expect(settle(requestStore.getScore("actor", 1_000))).resolves.toEqual({ ok: false });
      await expect(requestStore.hit("ip:a", 5, 1_000)).resolves.toEqual({ ok: false });
      expect(hit).not.toHaveBeenCalled();
    });

    it("counts parallel calls once", async () => {
      const requestStore = createStoreGuard(slowStore(30), guardOptions()).forRequest();
      const both = Promise.all([requestStore.isIsolated("actor"), requestStore.getScore("actor", 1_000)]);
      await vi.advanceTimersByTimeAsync(30);
      await expect(both).resolves.toEqual([
        { ok: true, value: true },
        { ok: true, value: 7 },
      ]);
      // 20 ms left: a 30 ms call now times out.
      const third = requestStore.hit("ip:a", 5, 1_000);
      await vi.advanceTimersByTimeAsync(20);
      await expect(third).resolves.toEqual({ ok: false });
    });

    it("does not count time spent outside store calls", async () => {
      const requestStore = createStoreGuard(slowStore(30), guardOptions()).forRequest();
      await settle(requestStore.hit("ip:a", 5, 1_000));
      // A slow identify() between two store calls.
      vi.advanceTimersByTime(500);
      const second = requestStore.getScore("actor", 1_000);
      await vi.advanceTimersByTimeAsync(19);
      await expect(Promise.race([second, Promise.resolve("pending")])).resolves.toBe("pending");
      await vi.advanceTimersByTimeAsync(1);
      await expect(second).resolves.toEqual({ ok: false });
    });

    it("gives each request its own budget", async () => {
      const guard = createStoreGuard(slowStore(30), guardOptions());
      await settle(guard.forRequest().hit("ip:a", 5, 1_000));
      await expect(settle(guard.forRequest().hit("ip:a", 5, 1_000))).resolves.toMatchObject({ ok: true });
    });

    it("clears the timer when the store answers in time", async () => {
      const requestStore = createStoreGuard(slowStore(10), guardOptions()).forRequest();
      const result = requestStore.hit("ip:a", 5, 1_000);
      await vi.advanceTimersByTimeAsync(10);
      await expect(result).resolves.toMatchObject({ ok: true });
      expect(vi.getTimerCount()).toBe(0);
    });

    it("creates no timer for a MemoryStore", async () => {
      const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
      const requestStore = createStoreGuard(new MemoryStore(), guardOptions()).forRequest();
      await expect(requestStore.hit("ip:a", 5, 1_000)).resolves.toEqual({ ok: true, value: { allowed: true, retryAfterMs: 0 } });
      await expect(requestStore.addScore("actor", 5, 1_000, 1_000)).resolves.toEqual({ ok: true, value: 5 });
      await expect(requestStore.isolate("actor", 1_000)).resolves.toEqual({ ok: true, value: undefined });
      await expect(requestStore.isIsolated("actor")).resolves.toEqual({ ok: true, value: true });
      expect(setTimeoutSpy).not.toHaveBeenCalled();
    });

    it("times a MemoryStore with a method replaced on the instance", async () => {
      const store = new MemoryStore();
      store.hit = store.hit.bind(store);
      const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
      const requestStore = createStoreGuard(store, guardOptions()).forRequest();
      await expect(requestStore.hit("ip:a", 5, 1_000)).resolves.toMatchObject({ ok: true });
      expect(setTimeoutSpy).toHaveBeenCalledOnce();
    });

    it("times a MemoryStore subclass like any other store", async () => {
      class SlowMemoryStore extends MemoryStore {}
      const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
      const requestStore = createStoreGuard(new SlowMemoryStore(), guardOptions()).forRequest();
      await expect(requestStore.hit("ip:a", 5, 1_000)).resolves.toMatchObject({ ok: true });
      expect(setTimeoutSpy).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe("failures", () => {
    it("turns a rejection into ok: false", async () => {
      const store = slowStore(5);
      store.fail = true;
      const requestStore = createStoreGuard(store, guardOptions()).forRequest();
      await expect(settle(requestStore.hit("ip:a", 5, 1_000))).resolves.toEqual({ ok: false });
      expect(vi.getTimerCount()).toBe(0);
    });

    it("turns a synchronous throw into ok: false", async () => {
      const store: Store = {
        ...slowStore(5),
        hit: () => {
          throw new Error("not async");
        },
      };
      const requestStore = createStoreGuard(store, guardOptions()).forRequest();
      await expect(requestStore.hit("ip:a", 5, 1_000)).resolves.toEqual({ ok: false });
    });

    it("turns a MemoryStore rejection into ok: false", async () => {
      const store = new MemoryStore();
      vi.spyOn(store, "getScore").mockRejectedValue(new Error("bug"));
      const onUnavailable = vi.fn<() => void>();
      const requestStore = createStoreGuard(store, guardOptions({ onUnavailable })).forRequest();
      await expect(requestStore.getScore("actor", 1_000)).resolves.toEqual({ ok: false });
      expect(onUnavailable).toHaveBeenCalledOnce();
    });

    it("ignores a rejection that arrives after the timeout", async () => {
      const store = slowStore(80);
      store.fail = true;
      const requestStore = createStoreGuard(store, guardOptions()).forRequest();
      const result = requestStore.hit("ip:a", 5, 1_000);
      await vi.advanceTimersByTimeAsync(50);
      await expect(result).resolves.toEqual({ ok: false });
      // The late rejection must not surface as an unhandled rejection.
      await vi.advanceTimersByTimeAsync(30);
    });
  });

  describe("circuit breaker", () => {
    it("skips the store for 2 s after a failure, then probes once", async () => {
      const store = slowStore(5);
      const hit = vi.spyOn(store, "hit");
      const guard = createStoreGuard(store, guardOptions());
      store.fail = true;
      await settle(guard.forRequest().hit("ip:a", 5, 1_000));
      expect(hit).toHaveBeenCalledTimes(1);

      store.fail = false;
      await vi.advanceTimersByTimeAsync(1_990);
      await expect(guard.forRequest().hit("ip:a", 5, 1_000)).resolves.toEqual({ ok: false });
      expect(hit).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(10);
      const probe = guard.forRequest().hit("ip:a", 5, 1_000);
      // Only one probe at a time.
      await expect(guard.forRequest().hit("ip:b", 5, 1_000)).resolves.toEqual({ ok: false });
      await expect(settle(probe)).resolves.toMatchObject({ ok: true });
      expect(hit).toHaveBeenCalledTimes(2);

      await expect(settle(guard.forRequest().hit("ip:b", 5, 1_000))).resolves.toMatchObject({ ok: true });
      expect(hit).toHaveBeenCalledTimes(3);
    });

    it("reopens when the probe fails", async () => {
      const store = slowStore(5);
      const hit = vi.spyOn(store, "hit");
      const guard = createStoreGuard(store, guardOptions());
      store.fail = true;
      await settle(guard.forRequest().hit("ip:a", 5, 1_000));
      vi.advanceTimersByTime(2_000);
      await expect(settle(guard.forRequest().hit("ip:a", 5, 1_000))).resolves.toEqual({ ok: false });
      expect(hit).toHaveBeenCalledTimes(2);

      store.fail = false;
      await expect(guard.forRequest().hit("ip:a", 5, 1_000)).resolves.toEqual({ ok: false });
      vi.advanceTimersByTime(2_000);
      await expect(settle(guard.forRequest().hit("ip:a", 5, 1_000))).resolves.toMatchObject({ ok: true });
      expect(hit).toHaveBeenCalledTimes(3);
    });

    it("reopens when the probe times out", async () => {
      const store = slowStore(5);
      const hit = vi.spyOn(store, "hit");
      const onUnavailable = vi.fn<() => void>();
      const guard = createStoreGuard(store, guardOptions({ onUnavailable }));
      store.fail = true;
      await settle(guard.forRequest().hit("ip:a", 5, 1_000));
      store.fail = false;
      vi.advanceTimersByTime(2_000);
      hit.mockImplementationOnce(() => new Promise(() => undefined));
      const probe = guard.forRequest().hit("ip:a", 5, 1_000);
      await vi.advanceTimersByTimeAsync(50);
      await expect(probe).resolves.toEqual({ ok: false });
      await expect(guard.forRequest().hit("ip:a", 5, 1_000)).resolves.toEqual({ ok: false });
      expect(hit).toHaveBeenCalledTimes(2);
      expect(onUnavailable).toHaveBeenCalledOnce();
    });

    it("keeps the probe for a call with enough budget left", async () => {
      const store = slowStore(5);
      const hit = vi.spyOn(store, "hit");
      const guard = createStoreGuard(store, guardOptions({ timeoutMs: 4_000 }));
      const resolveAfter = (ms: number): Promise<Hit> =>
        new Promise((resolve) => {
          setTimeout(resolve, ms, { allowed: true, retryAfterMs: 0 });
        });
      hit.mockImplementationOnce(() => resolveAfter(2_500));
      const slowRequest = guard.forRequest();
      const slowCall = slowRequest.hit("ip:slow", 5, 1_000);
      store.fail = true;
      const failing = guard.forRequest().hit("ip:a", 5, 1_000);
      await vi.advanceTimersByTimeAsync(5);
      await expect(failing).resolves.toEqual({ ok: false });
      store.fail = false;
      await vi.advanceTimersByTimeAsync(2_495);
      // A success from a call admitted before the circuit opened does not close it.
      await expect(slowCall).resolves.toMatchObject({ ok: true });
      // The cool-down is over, but this request has 1.5 s of its 4 s left: no probe, no store call.
      await expect(slowRequest.getScore("actor", 1_000)).resolves.toEqual({ ok: false });
      expect(hit).toHaveBeenCalledTimes(2);
      await expect(settle(guard.forRequest().hit("ip:b", 5, 1_000))).resolves.toMatchObject({ ok: true });
      expect(hit).toHaveBeenCalledTimes(3);
    });

    it("ignores a late failure from before an open, probe and close cycle", async () => {
      const store = slowStore(5);
      const hit = vi.spyOn(store, "hit");
      const guard = createStoreGuard(store, guardOptions({ timeoutMs: 10_000 }));
      hit.mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            setTimeout(reject, 5_000, new Error("late"));
          }),
      );
      const lateCall = guard.forRequest().hit("ip:late", 5, 1_000);
      store.fail = true;
      const failing = guard.forRequest().hit("ip:a", 5, 1_000);
      await vi.advanceTimersByTimeAsync(5);
      await expect(failing).resolves.toEqual({ ok: false });
      store.fail = false;
      vi.advanceTimersByTime(2_000);
      const probe = guard.forRequest().hit("ip:a", 5, 1_000);
      await vi.advanceTimersByTimeAsync(5);
      await expect(probe).resolves.toMatchObject({ ok: true });
      // The circuit is closed again when the call from before it opened finally fails.
      await vi.advanceTimersByTimeAsync(3_000);
      await expect(lateCall).resolves.toEqual({ ok: false });
      const after = guard.forRequest().hit("ip:b", 5, 1_000);
      await vi.advanceTimersByTimeAsync(5);
      await expect(after).resolves.toMatchObject({ ok: true });
      expect(hit).toHaveBeenCalledTimes(4);
    });

    it("opens on a timeout", async () => {
      const store = slowStore(60);
      const hit = vi.spyOn(store, "hit");
      const guard = createStoreGuard(store, guardOptions());
      await settle(guard.forRequest().hit("ip:a", 5, 1_000));
      await expect(guard.forRequest().hit("ip:a", 5, 1_000)).resolves.toEqual({ ok: false });
      expect(hit).toHaveBeenCalledTimes(1);
    });

    it("lets a late failure from before the opening leave the probe alone", async () => {
      const store = slowStore(5);
      const guard = createStoreGuard(store, guardOptions());
      store.fail = true;
      const first = guard.forRequest().hit("ip:a", 5, 1_000);
      const second = guard.forRequest().hit("ip:b", 5, 1_000);
      await vi.advanceTimersByTimeAsync(5);
      await Promise.all([first, second]);
      store.fail = false;
      vi.advanceTimersByTime(2_000);
      await expect(settle(guard.forRequest().hit("ip:a", 5, 1_000))).resolves.toMatchObject({ ok: true });
    });

    it("opens on a MemoryStore rejection without a timer", async () => {
      const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
      const onUnavailable = vi.fn<() => void>();
      const guard = createStoreGuard(new MemoryStore(), guardOptions({ onUnavailable }));
      // An invalid argument is a caller bug: the store rejects and the guard treats it as a failure.
      await expect(guard.forRequest().hit("ip:a", 5, Number.NaN)).resolves.toEqual({ ok: false });
      await expect(guard.forRequest().hit("ip:a", 5, 1_000)).resolves.toEqual({ ok: false });
      expect(onUnavailable).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(2_000);
      await expect(guard.forRequest().hit("ip:a", 5, 1_000)).resolves.toMatchObject({ ok: true });
      expect(setTimeoutSpy).not.toHaveBeenCalled();
    });

    it("applies to a MemoryStore too", async () => {
      const store = new MemoryStore();
      const hit = vi.spyOn(store, "hit").mockRejectedValueOnce(new Error("bug"));
      const guard = createStoreGuard(store, guardOptions());
      await expect(guard.forRequest().hit("ip:a", 5, 1_000)).resolves.toEqual({ ok: false });
      await expect(guard.forRequest().hit("ip:a", 5, 1_000)).resolves.toEqual({ ok: false });
      expect(hit).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(2_000);
      await expect(guard.forRequest().hit("ip:a", 5, 1_000)).resolves.toMatchObject({ ok: true });
    });
  });

  describe("onUnavailable", () => {
    it("is called at most once a minute", async () => {
      const store = slowStore(5);
      store.fail = true;
      const onUnavailable = vi.fn<() => void>();
      const guard = createStoreGuard(store, guardOptions({ onUnavailable }));
      await settle(guard.forRequest().hit("ip:a", 5, 1_000));
      const firstAlertAt = Date.now();
      // A failed probe every 2 s for just under a minute.
      while (Date.now() + 2_005 - firstAlertAt < 60_000) {
        vi.advanceTimersByTime(2_000);
        await settle(guard.forRequest().hit("ip:a", 5, 1_000));
      }
      expect(onUnavailable).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(2_000);
      await settle(guard.forRequest().hit("ip:a", 5, 1_000));
      expect(Date.now() - firstAlertAt).toBeGreaterThanOrEqual(60_000);
      expect(onUnavailable).toHaveBeenCalledTimes(2);
    });

    it("cannot fail a request by throwing", async () => {
      const store = slowStore(5);
      store.fail = true;
      const emitWarning = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
      const onUnavailable = vi.fn<() => void>(() => {
        throw new Error("log sink down");
      });
      const requestStore = createStoreGuard(store, guardOptions({ onUnavailable })).forRequest();
      await expect(settle(requestStore.hit("ip:a", 5, 1_000))).resolves.toEqual({ ok: false });
      expect(onUnavailable).toHaveBeenCalledOnce();
      expect(emitWarning).toHaveBeenCalledWith("egide: onUnavailable threw", { code: "EGIDE_ALERT_FAILED" });
    });
  });
});
