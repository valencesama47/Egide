import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { describeHitContract } from "../../../packages/core/test/store-contract.ts";
import { RedisStore } from "../src/redis-store.ts";

// These tests need a Redis server: start one with `docker run --rm -p 6379:6379 redis:7-alpine` and set
// EGIDE_REDIS_URL=redis://127.0.0.1:6379. CI does. Without the variable they are skipped.
const url = process.env.EGIDE_REDIS_URL;

// A fresh prefix per run, so that runs and test files never share keys on a server that is kept.
const prefix = `egide-test:${randomUUID()}:`;

const HALF_LIFE_MS = 600_000;
const DAY_MS = 86_400_000;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

if (url === undefined) {
  describe.skip("RedisStore (set EGIDE_REDIS_URL to run)", () => {
    it("needs a Redis server", () => undefined);
  });
} else {
  let redis: Redis;

  beforeAll(() => {
    redis = new Redis(url, { maxRetriesPerRequest: 1 });
  });

  afterAll(async () => {
    await redis.quit();
  });

  describeHitContract("RedisStore", () => {
    const client = new Redis(url, { maxRetriesPerRequest: 1 });
    return {
      store: new RedisStore(client, { prefix }),
      close: async () => {
        await client.quit();
      },
    };
  });

  describe("RedisStore", () => {
    const actor = (): string => `actor-${randomUUID()}`;
    const store = (): RedisStore => new RedisStore(redis, { prefix });

    it("expires a counter once its debt is paid", async () => {
      const key = `rl:expiry:${randomUUID()}`;
      await store().hit(key, 1, 200);
      expect(await redis.pttl(`${prefix}${key}`)).toBeGreaterThan(0);
      await sleep(300);
      expect(await redis.exists(`${prefix}${key}`)).toBe(0);
    });

    it("stores nothing for a refused request", async () => {
      const key = `rl:refused:${randomUUID()}`;
      await store().hit(key, 1, 60_000);
      const before = await redis.get(`${prefix}${key}`);
      await store().hit(key, 1, 60_000);
      expect(await redis.get(`${prefix}${key}`)).toBe(before);
    });

    it("adds points to a score and returns the new score", async () => {
      const id = actor();
      await expect(store().addScore(id, 25, HALF_LIFE_MS, DAY_MS)).resolves.toBe(25);
      const second = await store().addScore(id, 25, HALF_LIFE_MS, DAY_MS);
      expect(second).toBeGreaterThan(49.9);
      expect(second).toBeLessThanOrEqual(50);
    });

    it("decays a score with its half-life", async () => {
      const id = actor();
      await store().addScore(id, 80, 200, DAY_MS);
      await sleep(210);
      const score = await store().getScore(id, 200);
      expect(score).toBeGreaterThan(30);
      expect(score).toBeLessThan(42);
    });

    it("returns 0 for an unknown actor and for a score that has decayed to 1", async () => {
      const id = actor();
      await expect(store().getScore(id, HALF_LIFE_MS)).resolves.toBe(0);
      await expect(store().addScore(id, 1, HALF_LIFE_MS, DAY_MS)).resolves.toBe(0);
      await expect(store().getScore(id, HALF_LIFE_MS)).resolves.toBe(0);
    });

    it("drops a score at its ttl", async () => {
      const id = actor();
      await store().addScore(id, 80, HALF_LIFE_MS, 100);
      await sleep(150);
      await expect(store().getScore(id, HALF_LIFE_MS)).resolves.toBe(0);
    });

    it("isolates an actor until the ttl, and a shorter isolation does not cut it short", async () => {
      const id = actor();
      await expect(store().isIsolated(id)).resolves.toBe(false);
      await store().isolate(id, 300);
      await store().isolate(id, 50);
      await expect(store().isIsolated(id)).resolves.toBe(true);
      await sleep(100);
      await expect(store().isIsolated(id)).resolves.toBe(true);
      await sleep(250);
      await expect(store().isIsolated(id)).resolves.toBe(false);
    });

    it("keeps scores and isolations of one actor apart", async () => {
      const id = actor();
      await store().isolate(id, 60_000);
      await expect(store().getScore(id, HALF_LIFE_MS)).resolves.toBe(0);
    });

    it("rejects when Redis does, so that Egide opens its circuit", async () => {
      const broken = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 0, enableOfflineQueue: false });
      await expect(new RedisStore(broken).hit("rl:x", 1, 1_000)).rejects.toThrow();
      broken.disconnect();
    });
  });
}
