import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { MemoryStore, type MemoryStoreOptions } from "../src/store/memory-store.js";
import { describeHitContract } from "./store-contract.js";

const MINUTE = 60_000;
const HALF_LIFE = 10 * MINUTE;
const RETENTION = 30 * 24 * 60 * MINUTE;

function createStore(options: MemoryStoreOptions = {}): { store: MemoryStore; advance: (ms: number) => void } {
  let time = 1_000_000;
  const store = new MemoryStore({ now: () => time, ...options });
  return {
    store,
    advance: (ms) => {
      time += ms;
    },
  };
}

function key(prefix: string, index: number): string {
  return `${prefix}:${String(index)}`;
}

interface MapCalls {
  iterators: number;
  writes: number;
}

/**
 * Counts Map iterators created and Map.set / Map.delete calls made while `run` executes. Both are the
 * expensive operations here: a fresh iterator walks every slot freed since the last rehash, and in
 * V8 a delete plus set of the same key leaves a dead copy that every later lookup steps over.
 */
async function countMapCalls(run: () => Promise<void>): Promise<MapCalls> {
  const iterators = [
    vi.spyOn(Map.prototype, "entries"),
    vi.spyOn(Map.prototype, "keys"),
    vi.spyOn(Map.prototype, "values"),
    vi.spyOn(Map.prototype, Symbol.iterator),
  ];
  const writes = [vi.spyOn(Map.prototype, "set"), vi.spyOn(Map.prototype, "delete")];
  try {
    await run();
    const total = (spies: { mock: { calls: unknown[] } }[]): number =>
      spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
    return { iterators: total(iterators), writes: total(writes) };
  } finally {
    for (const spy of [...iterators, ...writes]) {
      spy.mockRestore();
    }
  }
}

describe("MemoryStore options", () => {
  it("accepts no options", async () => {
    const store = new MemoryStore();
    expect(store.size).toBe(0);
    await expect(store.hit("ip:a", 5, MINUTE)).resolves.toEqual({ allowed: true, retryAfterMs: 0 });
  });

  it.each([[null], ["100"], [1]])("refuses %j as options", (options) => {
    expect(() => new MemoryStore(options as unknown as MemoryStoreOptions)).toThrow(
      "egide: MemoryStore options must be an object",
    );
  });

  it("refuses an unknown option", () => {
    const misspelled = { maxKey: 10 };
    expect(() => new MemoryStore(misspelled as MemoryStoreOptions)).toThrow(
      'egide: unknown MemoryStore option "maxKey", expected maxKeys or now',
    );
  });

  it.each([[0], [1], [-5], [1.5], [Number.NaN], [Infinity], ["1000"], [null], [10_000_001]])(
    "refuses the maxKeys %j",
    (maxKeys) => {
      expect(() => new MemoryStore({ maxKeys: maxKeys as number })).toThrow(
        "egide: maxKeys must be an integer from 2 to 10000000",
      );
    },
  );

  it.each([[2], [10_000_000]])("accepts the maxKeys %i", (maxKeys) => {
    expect(() => new MemoryStore({ maxKeys })).not.toThrow();
  });

  it("refuses a clock that is not a function", () => {
    expect(() => new MemoryStore({ now: 5 as unknown as () => number })).toThrow("egide: now must be a function");
  });
});

describeHitContract("MemoryStore", () => ({ store: new MemoryStore() }));

describe("MemoryStore.hit", () => {
  it("lets in a burst of max, then refuses", async () => {
    const { store } = createStore();
    for (let i = 0; i < 3; i++) {
      await expect(store.hit("ip:a", 3, MINUTE)).resolves.toEqual({ allowed: true, retryAfterMs: 0 });
    }
    await expect(store.hit("ip:a", 3, MINUTE)).resolves.toEqual({ allowed: false, retryAfterMs: 20_000 });
  });

  it("gives the exact time until the next request passes", async () => {
    const { store, advance } = createStore();
    for (let i = 0; i < 3; i++) {
      await store.hit("ip:a", 3, MINUTE);
    }
    advance(5_000);
    await expect(store.hit("ip:a", 3, MINUTE)).resolves.toEqual({ allowed: false, retryAfterMs: 15_000 });
    advance(14_999);
    await expect(store.hit("ip:a", 3, MINUTE)).resolves.toEqual({ allowed: false, retryAfterMs: 1 });
    advance(1);
    await expect(store.hit("ip:a", 3, MINUTE)).resolves.toEqual({ allowed: true, retryAfterMs: 0 });
  });

  it("rounds retryAfterMs up to whole milliseconds", async () => {
    const { store, advance } = createStore();
    await store.hit("ip:a", 1, MINUTE);
    advance(0.25);
    await expect(store.hit("ip:a", 1, MINUTE)).resolves.toEqual({ allowed: false, retryAfterMs: MINUTE });
    advance(0.75);
    await expect(store.hit("ip:a", 1, MINUTE)).resolves.toEqual({ allowed: false, retryAfterMs: MINUTE - 1 });
  });

  it("does not let a refused request push the retry further away", async () => {
    const { store, advance } = createStore();
    await store.hit("ip:a", 1, MINUTE);
    for (let i = 0; i < 100; i++) {
      await store.hit("ip:a", 1, MINUTE);
    }
    advance(MINUTE);
    await expect(store.hit("ip:a", 1, MINUTE)).resolves.toEqual({ allowed: true, retryAfterMs: 0 });
  });

  it("refills one request every window / max", async () => {
    const { store, advance } = createStore();
    for (let i = 0; i < 5; i++) {
      await store.hit("ip:a", 5, MINUTE);
    }
    await expect(store.hit("ip:a", 5, MINUTE)).resolves.toMatchObject({ allowed: false });
    advance(12_000);
    await expect(store.hit("ip:a", 5, MINUTE)).resolves.toMatchObject({ allowed: true });
    await expect(store.hit("ip:a", 5, MINUTE)).resolves.toMatchObject({ allowed: false });
  });

  it("forgets a key whose debt is paid", async () => {
    const { store, advance } = createStore();
    await store.hit("ip:a", 2, MINUTE);
    await store.hit("ip:a", 2, MINUTE);
    advance(MINUTE);
    await expect(store.hit("ip:a", 2, MINUTE)).resolves.toEqual({ allowed: true, retryAfterMs: 0 });
    await expect(store.hit("ip:a", 2, MINUTE)).resolves.toEqual({ allowed: true, retryAfterMs: 0 });
    await expect(store.hit("ip:a", 2, MINUTE)).resolves.toMatchObject({ allowed: false });
  });

  it("keeps keys apart", async () => {
    const { store } = createStore();
    await store.hit("ip:a", 1, MINUTE);
    await expect(store.hit("ip:b", 1, MINUTE)).resolves.toMatchObject({ allowed: true });
  });

  it("evicts the least recently written counter when full", async () => {
    // 8 keys: 6 counters, 2 actor entries.
    const { store } = createStore({ maxKeys: 8 });
    for (const key of ["a", "b", "c", "d", "e", "f"]) {
      await store.hit(key, 2, MINUTE);
    }
    await store.hit("a", 2, MINUTE);
    await store.hit("g", 2, MINUTE);
    expect(store.size).toBe(6);
    // "b" was the oldest write, so its debt is gone and it passes twice. "a" was refreshed and is full.
    await expect(store.hit("b", 2, MINUTE)).resolves.toMatchObject({ allowed: true });
    await expect(store.hit("b", 2, MINUTE)).resolves.toMatchObject({ allowed: true });
    await expect(store.hit("a", 2, MINUTE)).resolves.toMatchObject({ allowed: false });
  });

  it("keeps a refused counter among the recent ones", async () => {
    const { store } = createStore({ maxKeys: 8 });
    await store.hit("limited", 1, MINUTE);
    for (const key of ["a", "b", "c", "d", "e"]) {
      await store.hit(key, 1, MINUTE);
    }
    await store.hit("limited", 1, MINUTE);
    await store.hit("f", 1, MINUTE);
    await expect(store.hit("limited", 1, MINUTE)).resolves.toMatchObject({ allowed: false });
  });

  it("sweeps expired counters a few at a time on writes", async () => {
    const { store, advance } = createStore();
    for (let i = 0; i < 20; i++) {
      await store.hit(`old:${String(i)}`, 1, MINUTE);
    }
    advance(MINUTE);
    // At most 8 entries are checked per write, so the 20 ended counters go over several writes.
    await store.hit("new:0", 1, MINUTE);
    expect(store.size).toBe(13);
    await store.hit("new:1", 1, MINUTE);
    expect(store.size).toBe(6);
    await store.hit("new:2", 1, MINUTE);
    await store.hit("new:3", 1, MINUTE);
    expect(store.size).toBe(4);
  });
});

describe("MemoryStore.hit bounds", () => {
  // GCRA with a burst of max cannot promise max requests in every interval of length per: a client
  // that spends its burst, then waits and spends what has refilled, gets up to 2 * max - 1 in `per`.
  // What it does promise is the bound below, which has no doubling at a window boundary.
  it("accepts at most max + floor(length / interval) requests in any interval", () => {
    const scenario = fc.record({
      max: fc.integer({ min: 1, max: 10 }),
      interval: fc.integer({ min: 1, max: 300 }),
      gaps: fc.array(fc.integer({ min: 0, max: 600 }), { minLength: 1, maxLength: 120 }),
    });
    return fc.assert(
      fc.asyncProperty(scenario, async ({ max, interval, gaps }) => {
        const windowMs = max * interval;
        const { store, advance } = createStore();
        const accepted: number[] = [];
        let at = 0;
        for (const gap of gaps) {
          at += gap;
          advance(gap);
          if ((await store.hit("k", max, windowMs)).allowed) {
            accepted.push(at);
          }
        }
        for (const start of accepted) {
          for (const length of [0, interval - 1, windowMs / 2, windowMs - 1, windowMs]) {
            const inside = accepted.filter((time) => time >= start && time <= start + length).length;
            expect(inside).toBeLessThanOrEqual(max + Math.floor(length / interval));
          }
        }
      }),
    );
  });

  it("never lets in more than max at the same instant", () => {
    return fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 10 }), fc.integer({ min: 1, max: 20 }), async (max, extra) => {
        const { store } = createStore();
        let allowed = 0;
        for (let i = 0; i < max + extra; i++) {
          if ((await store.hit("k", max, 60_000)).allowed) {
            allowed++;
          }
        }
        expect(allowed).toBe(max);
      }),
    );
  });

  it("tells a client to retry at a time that works", () => {
    return fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 10 }),
        fc.integer({ min: 1, max: 300 }),
        fc.array(fc.integer({ min: 0, max: 600 }), { maxLength: 60 }),
        async (max, interval, gaps) => {
          const { store, advance } = createStore();
          const windowMs = max * interval;
          for (const gap of gaps) {
            advance(gap);
            const verdict = await store.hit("k", max, windowMs);
            if (!verdict.allowed) {
              // One millisecond early is still refused, and exactly on time passes.
              advance(verdict.retryAfterMs - 1);
              expect((await store.hit("k", max, windowMs)).allowed).toBe(false);
              advance(1);
              expect((await store.hit("k", max, windowMs)).allowed).toBe(true);
            }
          }
        },
      ),
    );
  });
});

describe("MemoryStore scores", () => {
  it("returns 0 for an unknown actor", async () => {
    const { store } = createStore();
    await expect(store.getScore("actor", HALF_LIFE)).resolves.toBe(0);
  });

  it("adds points to the decayed score", async () => {
    const { store, advance } = createStore();
    await expect(store.addScore("actor", 50, HALF_LIFE, RETENTION)).resolves.toBe(50);
    advance(HALF_LIFE);
    await expect(store.addScore("actor", 5, HALF_LIFE, RETENTION)).resolves.toBe(30);
  });

  it("decays 80 to about 28 after 15 minutes and 20 after 20 minutes", async () => {
    const { store, advance } = createStore();
    await store.addScore("actor", 80, HALF_LIFE, RETENTION);
    advance(15 * MINUTE);
    const at15 = await store.getScore("actor", HALF_LIFE);
    expect(at15).toBeCloseTo(28.28, 2);
    advance(5 * MINUTE);
    const at20 = await store.getScore("actor", HALF_LIFE);
    expect(at20).toBeCloseTo(20, 10);
  });

  it("deletes a score that decays below 1", async () => {
    const { store, advance } = createStore();
    await store.addScore("actor", 4, HALF_LIFE, RETENTION);
    advance(2 * HALF_LIFE - 1);
    expect(await store.getScore("actor", HALF_LIFE)).toBeCloseTo(1, 5);
    expect(store.size).toBe(1);
    advance(1);
    await expect(store.getScore("actor", HALF_LIFE)).resolves.toBe(0);
    expect(store.size).toBe(0);
  });

  it("does not store a score of 1 or less and reports it as 0", async () => {
    const { store } = createStore();
    await expect(store.addScore("actor", 0.5, HALF_LIFE, RETENTION)).resolves.toBe(0);
    await expect(store.addScore("actor", 1, HALF_LIFE, RETENTION)).resolves.toBe(0);
    expect(store.size).toBe(0);
  });

  it("does not evict a live score for a score of exactly 1", async () => {
    const { store } = createStore({ maxKeys: 8 });
    await store.addScore("a", 70, HALF_LIFE, RETENTION);
    await store.addScore("b", 50, HALF_LIFE, RETENTION);
    await expect(store.addScore("c", 1, HALF_LIFE, RETENTION)).resolves.toBe(0);
    await expect(store.getScore("b", HALF_LIFE)).resolves.toBe(50);
    expect(store.size).toBe(2);
  });

  it("does not raise a score when the clock goes back", async () => {
    const { store, advance } = createStore();
    await store.addScore("actor", 30, HALF_LIFE, RETENTION);
    advance(-60 * MINUTE);
    await expect(store.getScore("actor", HALF_LIFE)).resolves.toBe(30);
    await expect(store.addScore("actor", 5, HALF_LIFE, RETENTION)).resolves.toBe(35);
  });

  it("expires a score after its ttl even when it is still high", async () => {
    const { store, advance } = createStore();
    await store.addScore("actor", 80, HALF_LIFE, 5 * MINUTE);
    advance(5 * MINUTE - 1);
    await expect(store.getScore("actor", HALF_LIFE)).resolves.toBeGreaterThan(50);
    advance(1);
    await expect(store.getScore("actor", HALF_LIFE)).resolves.toBe(0);
    expect(store.size).toBe(0);
  });

  it("restarts from the new points after the ttl", async () => {
    const { store, advance } = createStore();
    await store.addScore("actor", 80, HALF_LIFE, MINUTE);
    advance(MINUTE);
    await expect(store.addScore("actor", 5, HALF_LIFE, MINUTE)).resolves.toBe(5);
  });

  it("pushes the ttl back on each write", async () => {
    const { store, advance } = createStore();
    await store.addScore("actor", 80, HALF_LIFE, 2 * MINUTE);
    advance(MINUTE);
    await store.addScore("actor", 5, HALF_LIFE, 2 * MINUTE);
    advance(MINUTE + 1);
    await expect(store.getScore("actor", HALF_LIFE)).resolves.toBeGreaterThan(1);
  });

  it("sweeps decayed scores on writes", async () => {
    const { store, advance } = createStore();
    for (let i = 0; i < 4; i++) {
      await store.addScore(`old:${String(i)}`, 2, HALF_LIFE, RETENTION);
    }
    advance(2 * HALF_LIFE);
    await store.addScore("new", 10, HALF_LIFE, RETENTION);
    expect(store.size).toBe(1);
  });
});

describe("MemoryStore isolations", () => {
  it("isolates an actor until the ttl ends", async () => {
    const { store, advance } = createStore();
    await expect(store.isIsolated("actor")).resolves.toBe(false);
    await store.isolate("actor", 15 * MINUTE);
    advance(15 * MINUTE - 1);
    await expect(store.isIsolated("actor")).resolves.toBe(true);
    advance(1);
    await expect(store.isIsolated("actor")).resolves.toBe(false);
    expect(store.size).toBe(0);
  });

  it("extends the isolation when called again", async () => {
    const { store, advance } = createStore();
    await store.isolate("actor", MINUTE);
    advance(30_000);
    await store.isolate("actor", MINUTE);
    advance(45_000);
    await expect(store.isIsolated("actor")).resolves.toBe(true);
    expect(store.size).toBe(1);
  });

  it("never shortens a running isolation", async () => {
    const { store, advance } = createStore();
    await store.isolate("actor", 15 * MINUTE);
    await store.isolate("actor", MINUTE);
    advance(10 * MINUTE);
    await expect(store.isIsolated("actor")).resolves.toBe(true);
  });

  it("keeps the score decaying during an isolation", async () => {
    const { store, advance } = createStore();
    await store.addScore("actor", 80, HALF_LIFE, RETENTION);
    await store.isolate("actor", 15 * MINUTE);
    advance(15 * MINUTE);
    await expect(store.isIsolated("actor")).resolves.toBe(false);
    expect(await store.getScore("actor", HALF_LIFE)).toBeCloseTo(28.28, 2);
  });
});

describe("MemoryStore actor space", () => {
  // maxKeys 8 leaves 2 slots for scores and isolations.
  const maxKeys = 8;

  // The bounds are call counts, so a loaded machine must not fail it on time.
  it("keeps an isolation while counters are flooded", { timeout: 20_000 }, async () => {
    const { store } = createStore();
    await store.isolate("attacker", 15 * MINUTE);
    await store.addScore("attacker", 80, HALF_LIFE, RETENTION);
    const calls = await countMapCalls(async () => {
      for (let i = 0; i < 100_000; i++) {
        await store.hit(key("ip", i), 1, MINUTE);
      }
    });
    expect(calls.iterators).toBeLessThan(1_000);
    // One set per new key and one delete per eviction (25 000), nothing per lookup.
    expect(calls.writes).toBeLessThanOrEqual(100_000 + 25_000);
    await expect(store.isIsolated("attacker")).resolves.toBe(true);
    await expect(store.getScore("attacker", HALF_LIFE)).resolves.toBe(80);
    expect(store.size).toBe(75_000 + 2);
  });

  it("rewrites a hot counter in place when the store is full", async () => {
    const { store } = createStore();
    for (let i = 0; i < 75_000; i++) {
      await store.hit(key("ip", i), 1, MINUTE);
    }
    const calls = await countMapCalls(async () => {
      for (let i = 0; i < 100_000; i++) {
        await store.hit("ip:attacker", 1, MINUTE);
      }
    });
    expect(calls.writes).toBeLessThan(1_000);
    await expect(store.hit("ip:attacker", 1, MINUTE)).resolves.toMatchObject({ allowed: false });
  });

  it("rewrites a hot score in place when the actor space is full", async () => {
    const { store } = createStore();
    for (let i = 0; i < 25_000; i++) {
      await store.addScore(key("actor", i), 50, HALF_LIFE, RETENTION);
    }
    const calls = await countMapCalls(async () => {
      for (let i = 0; i < 100_000; i++) {
        await store.addScore("hot", 2, HALF_LIFE, RETENTION);
      }
    });
    expect(calls.writes).toBeLessThan(1_000);
    await expect(store.getScore("hot", HALF_LIFE)).resolves.toBe(200_000);
    expect(store.size).toBe(25_000);
  });

  it("evicts the lowest score first", async () => {
    const { store } = createStore({ maxKeys });
    await store.addScore("high", 70, HALF_LIFE, RETENTION);
    await store.addScore("low", 10, HALF_LIFE, RETENTION);
    await store.addScore("new", 30, HALF_LIFE, RETENTION);
    await expect(store.getScore("low", HALF_LIFE)).resolves.toBe(0);
    await expect(store.getScore("high", HALF_LIFE)).resolves.toBe(70);
    await expect(store.getScore("new", HALF_LIFE)).resolves.toBe(30);
  });

  it("admits a new score lower than every stored one", async () => {
    const { store } = createStore({ maxKeys });
    await store.addScore("a", 70, HALF_LIFE, RETENTION);
    await store.addScore("b", 50, HALF_LIFE, RETENTION);
    await expect(store.addScore("c", 5, HALF_LIFE, RETENTION)).resolves.toBe(5);
    await expect(store.getScore("c", HALF_LIFE)).resolves.toBe(5);
    await expect(store.getScore("b", HALF_LIFE)).resolves.toBe(0);
    await expect(store.getScore("a", HALF_LIFE)).resolves.toBe(70);
  });

  it("still updates a known score when the space is full", async () => {
    const { store } = createStore({ maxKeys });
    await store.addScore("a", 70, HALF_LIFE, RETENTION);
    await store.addScore("b", 50, HALF_LIFE, RETENTION);
    await expect(store.addScore("b", 5, HALF_LIFE, RETENTION)).resolves.toBe(55);
  });

  it("evicts a score to make room for an isolation", async () => {
    const { store } = createStore({ maxKeys });
    await store.addScore("a", 70, HALF_LIFE, RETENTION);
    await store.addScore("b", 50, HALF_LIFE, RETENTION);
    await store.isolate("a", MINUTE);
    await expect(store.isIsolated("a")).resolves.toBe(true);
    await expect(store.getScore("b", HALF_LIFE)).resolves.toBe(0);
    await expect(store.getScore("a", HALF_LIFE)).resolves.toBe(70);
  });

  it("never evicts an active isolation", async () => {
    const { store } = createStore({ maxKeys });
    await store.isolate("a", MINUTE);
    await store.isolate("b", MINUTE);
    await expect(store.addScore("c", 80, HALF_LIFE, RETENTION)).resolves.toBe(80);
    await store.isolate("c", MINUTE);
    await expect(store.isIsolated("a")).resolves.toBe(true);
    await expect(store.isIsolated("b")).resolves.toBe(true);
    await expect(store.getScore("c", HALF_LIFE)).resolves.toBe(0);
    await expect(store.isIsolated("c")).resolves.toBe(false);
    expect(store.size).toBe(2);
  });

  it("reuses the slot of an ended isolation", async () => {
    const { store, advance } = createStore({ maxKeys });
    await store.isolate("a", MINUTE);
    await store.isolate("b", 2 * MINUTE);
    advance(MINUTE);
    // The sweep run by this write finds "a" ended and frees its slot.
    await store.isolate("c", MINUTE);
    await expect(store.isIsolated("c")).resolves.toBe(true);
    await expect(store.isIsolated("b")).resolves.toBe(true);
  });

  // With 100 actor slots filled one write at a time, the sweep cursor ends in the middle of the list,
  // so the next sweep does not reach the ended entries at its head: the eviction sample has to.
  it("frees an ended isolation found while making room", async () => {
    const { store, advance } = createStore({ maxKeys: 400 });
    for (let i = 0; i < 100; i++) {
      await store.isolate(key("actor", i), i < 16 ? MINUTE : 10 * MINUTE);
    }
    advance(MINUTE);
    await store.addScore("late", 40, HALF_LIFE, RETENTION);
    await expect(store.getScore("late", HALF_LIFE)).resolves.toBe(40);
    await expect(store.isIsolated("actor:16")).resolves.toBe(true);
    expect(store.size).toBe(100);
  });

  it("frees a decayed score found while making room", async () => {
    const { store, advance } = createStore({ maxKeys: 400 });
    for (let i = 0; i < 100; i++) {
      await store.addScore(key("actor", i), i < 16 ? 1.5 : 80, HALF_LIFE, RETENTION);
    }
    advance(HALF_LIFE);
    await store.addScore("late", 2, HALF_LIFE, RETENTION);
    await expect(store.getScore("late", HALF_LIFE)).resolves.toBe(2);
    await expect(store.getScore("actor:16", HALF_LIFE)).resolves.toBe(40);
    expect(store.size).toBe(100);
  });

  it("only looks at the oldest entries when the space is full", async () => {
    const { store } = createStore({ maxKeys: 400 });
    for (let i = 0; i < 50; i++) {
      await store.isolate(key("isolated", i), MINUTE);
      await store.addScore(key("scored", i), i < 16 ? 80 : 3, HALF_LIFE, RETENTION);
    }
    await store.addScore("new", 5, HALF_LIFE, RETENTION);
    await expect(store.getScore("new", HALF_LIFE)).resolves.toBe(5);
    // Scores of 3 exist further in, but only the 16 oldest scores (all 80) were compared.
    await expect(store.getScore("scored:0", HALF_LIFE)).resolves.toBe(0);
    await expect(store.getScore("scored:1", HALF_LIFE)).resolves.toBe(80);
    await expect(store.getScore("scored:49", HALF_LIFE)).resolves.toBe(3);
    expect(store.size).toBe(100);
  });

  it("keeps evicting from the oldest entries across many writes", async () => {
    const { store } = createStore({ maxKeys: 400 });
    for (let i = 0; i < 100; i++) {
      await store.addScore(key("first", i), 50, HALF_LIFE, RETENTION);
    }
    for (let i = 0; i < 100; i++) {
      await store.addScore(key("second", i), 50, HALF_LIFE, RETENTION);
    }
    await expect(store.getScore("first:99", HALF_LIFE)).resolves.toBe(0);
    await expect(store.getScore("second:0", HALF_LIFE)).resolves.toBe(50);
    expect(store.size).toBe(100);
  });

  it("never holds more than maxKeys keys", () => {
    const operation = fc.oneof(
      fc.record({
        kind: fc.constant("hit" as const),
        key: fc.nat({ max: 30 }),
        max: fc.integer({ min: 1, max: 10 }),
        windowMs: fc.integer({ min: 1, max: 5_000 }),
      }),
      fc.record({
        kind: fc.constant("addScore" as const),
        key: fc.nat({ max: 30 }),
        points: fc.integer({ min: 0, max: 90 }),
        ttlMs: fc.integer({ min: 1, max: 5_000 }),
      }),
      fc.record({ kind: fc.constant("isolate" as const), key: fc.nat({ max: 30 }), ttlMs: fc.integer({ min: 1, max: 5_000 }) }),
      fc.record({ kind: fc.constant("advance" as const), ms: fc.nat({ max: 3_000 }) }),
    );
    return fc.assert(
      fc.asyncProperty(fc.integer({ min: 2, max: 20 }), fc.array(operation, { maxLength: 200 }), async (maxKeys, operations) => {
        const { store, advance } = createStore({ maxKeys });
        for (const op of operations) {
          switch (op.kind) {
            case "hit":
              await store.hit(`k${String(op.key)}`, op.max, op.windowMs);
              break;
            case "addScore":
              await store.addScore(`a${String(op.key)}`, op.points, 1_000, op.ttlMs);
              break;
            case "isolate":
              await store.isolate(`a${String(op.key)}`, op.ttlMs);
              break;
            case "advance":
              advance(op.ms);
              break;
          }
          expect(store.size).toBeLessThanOrEqual(maxKeys);
        }
      }),
    );
  });
});

describe("MemoryStore arguments", () => {
  const { store } = createStore();

  it.each([[0], [-1], [Number.NaN], [Infinity], ["60000"]])("rejects the windowMs %j", async (windowMs) => {
    await expect(store.hit("ip:a", 5, windowMs as number)).rejects.toThrow(
      "egide: windowMs must be a positive finite number",
    );
  });

  it.each([[0], [-1], [1.5], [Number.NaN], [Infinity], ["5"]])("rejects the max %j", async (max) => {
    await expect(store.hit("ip:a", max as number, MINUTE)).rejects.toThrow("egide: max must be a positive integer");
  });

  it.each([[-1], [Number.NaN], [Infinity], ["5"]])("rejects the points %j", async (points) => {
    await expect(store.addScore("actor", points as number, HALF_LIFE, RETENTION)).rejects.toThrow(
      "egide: points must be a finite number of at least 0",
    );
  });

  it("rejects a bad halfLifeMs or ttlMs", async () => {
    await expect(store.addScore("actor", 5, Number.NaN, RETENTION)).rejects.toThrow(
      "egide: halfLifeMs must be a positive finite number",
    );
    await expect(store.addScore("actor", 5, HALF_LIFE, 0)).rejects.toThrow("egide: ttlMs must be a positive finite number");
    await expect(store.getScore("actor", -1)).rejects.toThrow("egide: halfLifeMs must be a positive finite number");
    await expect(store.isolate("actor", Infinity)).rejects.toThrow("egide: ttlMs must be a positive finite number");
  });

  it("rejects keys that are not strings", async () => {
    const notAString = 1 as unknown as string;
    await expect(store.hit(notAString, 5, MINUTE)).rejects.toThrow("egide: key must be a string");
    await expect(store.addScore(notAString, 5, HALF_LIFE, RETENTION)).rejects.toThrow("egide: actor must be a string");
    await expect(store.getScore(notAString, HALF_LIFE)).rejects.toThrow("egide: actor must be a string");
    await expect(store.isolate(notAString, MINUTE)).rejects.toThrow("egide: actor must be a string");
    await expect(store.isIsolated(notAString)).rejects.toThrow("egide: actor must be a string");
  });

  it("stores nothing for a rejected call", () => {
    expect(store.size).toBe(0);
  });
});

describe("MemoryStore with a clock that returns NaN", () => {
  it("does not keep the entries it wrote forever", async () => {
    let time = Number.NaN;
    const store = new MemoryStore({ now: () => time });
    await store.hit("ip:a", 1, MINUTE);
    await store.addScore("actor", 50, HALF_LIFE, RETENTION);
    await store.isolate("actor", MINUTE);
    time = 1_000_000;
    await expect(store.hit("ip:a", 1, MINUTE)).resolves.toEqual({ allowed: true, retryAfterMs: 0 });
    await expect(store.getScore("actor", HALF_LIFE)).resolves.toBe(0);
    await expect(store.isIsolated("actor")).resolves.toBe(false);
    expect(store.size).toBe(1);
  });
});

describe("MemoryStore against a plain model", () => {
  // Without eviction the store must answer like a Map that never forgets, read through the same rules.
  interface Model {
    counters: Map<string, number>;
    scores: Map<string, { score: number; at: number; expiresAt: number }>;
    isolations: Map<string, number>;
  }

  const MODEL_HALF_LIFE = 1_000;

  function modelScore(model: Model, actor: string, now: number): number {
    const entry = model.scores.get(actor);
    if (entry === undefined || now >= entry.expiresAt) {
      return 0;
    }
    const score = entry.score * 0.5 ** ((now - entry.at) / MODEL_HALF_LIFE);
    return score > 1 ? score : 0;
  }

  // Points whose base 2 logarithm is irrational, so a decayed score never lands exactly on 1.
  const points = fc.constantFrom(3, 5, 7, 11, 25, 50, 80);
  const actor = fc.nat({ max: 5 }).map((index) => key("a", index));
  const operation = fc.oneof(
    fc.record({ kind: fc.constant("hit" as const), key: fc.nat({ max: 5 }) }),
    fc.record({ kind: fc.constant("addScore" as const), actor, points, ttlMs: fc.integer({ min: 1, max: 5_000 }) }),
    fc.record({ kind: fc.constant("getScore" as const), actor }),
    fc.record({ kind: fc.constant("isolate" as const), actor, ttlMs: fc.integer({ min: 1, max: 5_000 }) }),
    fc.record({ kind: fc.constant("isIsolated" as const), actor }),
    fc.record({ kind: fc.constant("advance" as const), ms: fc.nat({ max: 3_000 }) }),
  );

  it("matches the model while under the cap", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(operation, { maxLength: 150 }), async (operations) => {
        let now = 1_000_000;
        const store = new MemoryStore({ maxKeys: 1_000, now: () => now });
        const model: Model = { counters: new Map(), scores: new Map(), isolations: new Map() };
        for (const op of operations) {
          switch (op.kind) {
            case "hit": {
              // A key always has the same limit, as a route does. The window divides by max exactly.
              const max = (op.key % 3) + 1;
              const windowMs = max * 400;
              const name = key("k", op.key);
              const tat = Math.max(model.counters.get(name) ?? now, now);
              const excess = tat - now - (windowMs - windowMs / max);
              if (excess > 0) {
                expect(await store.hit(name, max, windowMs)).toEqual({ allowed: false, retryAfterMs: excess });
              } else {
                model.counters.set(name, tat + windowMs / max);
                expect(await store.hit(name, max, windowMs)).toEqual({ allowed: true, retryAfterMs: 0 });
              }
              break;
            }
            case "addScore": {
              const score = modelScore(model, op.actor, now) + op.points;
              model.scores.set(op.actor, { score, at: now, expiresAt: now + op.ttlMs });
              expect(await store.addScore(op.actor, op.points, MODEL_HALF_LIFE, op.ttlMs)).toBeCloseTo(score, 9);
              break;
            }
            case "getScore":
              expect(await store.getScore(op.actor, MODEL_HALF_LIFE)).toBeCloseTo(modelScore(model, op.actor, now), 9);
              break;
            case "isolate":
              model.isolations.set(op.actor, Math.max(model.isolations.get(op.actor) ?? now, now + op.ttlMs));
              await store.isolate(op.actor, op.ttlMs);
              break;
            case "isIsolated":
              expect(await store.isIsolated(op.actor)).toBe(now < (model.isolations.get(op.actor) ?? now));
              break;
            case "advance":
              now += op.ms;
              break;
          }
        }
      }),
    );
  });
});
