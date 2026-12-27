import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Store } from "../src/types.js";

export interface StoreUnderTest {
  store: Store;
  close?: () => Promise<void>;
}

const MAX = 3;
const WINDOW_MS = 900;
const INTERVAL_MS = WINDOW_MS / MAX;
// Real clocks: a store with its own clock, such as a Redis server, cannot be driven by a fake one.
// The margin keeps a loaded machine from turning a refill that is due into a refusal.
const MARGIN_MS = 120;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * What `hit()` must do, whatever the store behind it. Run against MemoryStore and against the Redis
 * example, so a store of your own can be checked against the same rules: copy this file and call it
 * with a function that opens your store.
 */
export function describeHitContract(name: string, open: () => Promise<StoreUnderTest> | StoreUnderTest): void {
  describe(`${name}: hit() contract`, () => {
    let store: Store;
    let close: (() => Promise<void>) | undefined;
    // A fresh key per test, so one test never leaves a debt for the next, and a store that outlives
    // the run (Redis) does not mix runs.
    const newKey = (): string => `rl:contract:${randomUUID()}`;

    beforeAll(async () => {
      ({ store, close } = await open());
    });

    afterAll(async () => {
      await close?.();
    });

    async function exhaust(key: string): Promise<void> {
      for (let i = 0; i < MAX; i++) {
        expect(await store.hit(key, MAX, WINDOW_MS)).toEqual({ allowed: true, retryAfterMs: 0 });
      }
    }

    it("lets in a burst of max, then refuses", async () => {
      const key = newKey();
      await exhaust(key);
      const refused = await store.hit(key, MAX, WINDOW_MS);
      expect(refused.allowed).toBe(false);
    });

    it("tells how long to wait, at most one refill interval, in whole milliseconds", async () => {
      const key = newKey();
      await exhaust(key);
      const { retryAfterMs } = await store.hit(key, MAX, WINDOW_MS);
      expect(Number.isInteger(retryAfterMs)).toBe(true);
      expect(retryAfterMs).toBeGreaterThan(0);
      expect(retryAfterMs).toBeLessThanOrEqual(INTERVAL_MS);
    });

    it("keeps keys apart", async () => {
      const first = newKey();
      await exhaust(first);
      await expect(store.hit(newKey(), MAX, WINDOW_MS)).resolves.toEqual({ allowed: true, retryAfterMs: 0 });
    });

    it("lets in one request when one interval has passed", async () => {
      const key = newKey();
      await exhaust(key);
      await sleep(INTERVAL_MS + MARGIN_MS);
      expect((await store.hit(key, MAX, WINDOW_MS)).allowed).toBe(true);
      expect((await store.hit(key, MAX, WINDOW_MS)).allowed).toBe(false);
    });

    it("does not push the retry further away when a refused client keeps sending", async () => {
      const key = newKey();
      await exhaust(key);
      for (let i = 0; i < 30; i++) {
        await store.hit(key, MAX, WINDOW_MS);
      }
      await sleep(INTERVAL_MS + MARGIN_MS);
      expect((await store.hit(key, MAX, WINDOW_MS)).allowed).toBe(true);
    });

    it("counts requests that arrive together once each", async () => {
      const key = newKey();
      const verdicts = await Promise.all(Array.from({ length: MAX * 4 }, () => store.hit(key, MAX, WINDOW_MS)));
      expect(verdicts.filter((verdict) => verdict.allowed)).toHaveLength(MAX);
    });
  });
}
