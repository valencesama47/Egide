import type { Store } from "../types.js";
import { MemoryStore } from "./memory-store.js";

export type StoreResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false };

/** The store methods for one request. A failure, timeout or open circuit gives `{ ok: false }`, never a rejection. */
export interface RequestStore {
  hit(key: string, windowMs: number): Promise<StoreResult<{ count: number; resetMs: number }>>;
  addScore(actor: string, points: number, halfLifeMs: number, ttlMs: number): Promise<StoreResult<number>>;
  getScore(actor: string, halfLifeMs: number): Promise<StoreResult<number>>;
  isolate(actor: string, ttlMs: number): Promise<StoreResult<undefined>>;
  isIsolated(actor: string): Promise<StoreResult<boolean>>;
}

export interface StoreGuardOptions {
  /** Store time allowed to one request, shared by all of its calls, in milliseconds. */
  timeoutMs: number;
  /**
   * Called when a store call fails or times out, at most once a minute. An exception it throws is
   * caught and reported with `process.emitWarning`, so a broken alert cannot fail the request.
   */
  onUnavailable: () => void;
  /** Monotonic clock in milliseconds, for tests. Default `performance.now`. */
  now?: () => number;
}

export interface StoreGuard {
  /** Call once per request: the time budget is shared by every call made through the returned object. */
  forRequest(): RequestStore;
}

const FAILED: StoreResult<never> = Object.freeze({ ok: false });

// Long enough to stop hammering a store that is down, short enough that limits come back quickly.
const COOL_DOWN_MS = 2_000;
// Same bound as storeTimeoutMs. Above 2^31 - 1 ms, setTimeout would also fire after 1 ms.
const MAX_TIMEOUT_MS = 10_000;
const ALERT_INTERVAL_MS = 60_000;

const STORE_METHODS = ["hit", "addScore", "getScore", "isolate", "isIsolated"] as const;

/**
 * Wraps a store for the request pipeline. Each request gets `timeoutMs` of store time in total, so a
 * slow store adds at most that much to a request. After a failure, a circuit breaker skips the store
 * for COOL_DOWN_MS, then lets a single probe call through: success closes it, failure reopens it.
 * A rejection is always a failure; a timeout only when the call had at least half of `timeoutMs`
 * left, so a request that spent its budget on earlier calls cannot open the circuit for everyone.
 *
 * The pipeline must only pass validated arguments. MemoryStore rejects a NaN or negative duration,
 * and a rejection that repeats on every call would keep the circuit open, switching limits and
 * scores off for the whole process.
 */
export function createStoreGuard(store: Store, options: StoreGuardOptions): StoreGuard {
  parseStore(store);
  const { timeoutMs, onUnavailable, now } = parseOptions(options);
  const breaker = new CircuitBreaker(now);
  const alert = throttle(onUnavailable, now);
  // A MemoryStore settles in the same tick, so a timer would only add cost. A subclass, a wrapper or a
  // spy may be slow, hence the exact prototype check. A MemoryStore from another copy of this package
  // takes the timed path, slower but still correct. No brand: any object could claim one, and a false
  // claim would let a hanging store hang the request.
  const settlesInline =
    Object.getPrototypeOf(store) === MemoryStore.prototype &&
    !STORE_METHODS.some((method) => Object.hasOwn(store, method));
  // A call left with less than this cannot tell a slow store from a short budget, so its timeout does
  // not count against the store.
  const fairShareMs = timeoutMs / 2;

  function call<T>(budget: RequestBudget, run: () => Promise<T>): Promise<StoreResult<T>> {
    if (settlesInline) {
      return callInline(run);
    }
    return callTimed(budget, run);
  }

  async function callInline<T>(run: () => Promise<T>): Promise<StoreResult<T>> {
    const admission = breaker.admit(true);
    if (admission === undefined) {
      return FAILED;
    }
    try {
      const value = await run();
      breaker.succeed(admission);
      return { ok: true, value };
    } catch {
      fail(admission);
      return FAILED;
    }
  }

  async function callTimed<T>(budget: RequestBudget, run: () => Promise<T>): Promise<StoreResult<T>> {
    const remaining = budget.remaining();
    if (remaining <= 0) {
      return FAILED;
    }
    const fair = remaining >= fairShareMs;
    // A probe decides for the whole process, so it only goes out with enough time to be fair.
    const admission = breaker.admit(fair);
    if (admission === undefined) {
      return FAILED;
    }
    budget.start();
    const outcome = await raceDeadline(run, remaining);
    budget.end();
    if (outcome === "timeout") {
      if (fair) {
        fail(admission);
      }
      return FAILED;
    }
    if (outcome.ok) {
      breaker.succeed(admission);
    } else {
      fail(admission);
    }
    return outcome;
  }

  function fail(admission: Admission): void {
    if (breaker.fail(admission)) {
      alert();
    }
  }

  return {
    forRequest(): RequestStore {
      const budget = new RequestBudget(timeoutMs, now);
      return {
        hit: (key, windowMs) => call(budget, () => store.hit(key, windowMs)),
        addScore: (actor, points, halfLifeMs, ttlMs) =>
          call(budget, () => store.addScore(actor, points, halfLifeMs, ttlMs)),
        getScore: (actor, halfLifeMs) => call(budget, () => store.getScore(actor, halfLifeMs)),
        isolate: (actor, ttlMs) => call(budget, async () => {
          await store.isolate(actor, ttlMs);
          return undefined;
        }),
        isIsolated: (actor) => call(budget, () => store.isIsolated(actor)),
      };
    },
  };
}

async function raceDeadline<T>(run: () => Promise<T>, delayMs: number): Promise<StoreResult<T> | "timeout"> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<"timeout">((resolve) => {
    timer = setTimeout(resolve, delayMs, "timeout");
  });
  // The executor turns a synchronous throw from a non-async store method into a rejection.
  const attempt = new Promise<T>((resolve) => {
    resolve(run());
  }).then(
    (value): StoreResult<T> => ({ ok: true, value }),
    (): StoreResult<T> => FAILED,
  );
  try {
    return await Promise.race([attempt, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Store time used by one request. Only time with at least one call in flight counts, so a slow
 * `identify` between two store calls does not eat the budget and switch rate limits off. Parallel
 * calls (isIsolated and getScore) share the same wall-clock time instead of adding up.
 */
class RequestBudget {
  readonly #limitMs: number;
  readonly #now: () => number;
  #spentMs = 0;
  #inFlight = 0;
  #busySince = 0;

  constructor(limitMs: number, now: () => number) {
    this.#limitMs = limitMs;
    this.#now = now;
  }

  remaining(): number {
    const running = this.#inFlight > 0 ? this.#now() - this.#busySince : 0;
    return this.#limitMs - this.#spentMs - running;
  }

  start(): void {
    if (this.#inFlight++ === 0) {
      this.#busySince = this.#now();
    }
  }

  end(): void {
    if (--this.#inFlight === 0) {
      this.#spentMs += this.#now() - this.#busySince;
    }
  }
}

interface Admission {
  readonly probe: boolean;
  readonly generation: number;
}

/**
 * Every state change bumps the generation, and an outcome only counts if the call was admitted in
 * the current one. A call can stay in flight for up to MAX_TIMEOUT_MS, longer than the cool-down,
 * so otherwise a late failure from before an open, probe, close cycle would reopen the circuit.
 */
class CircuitBreaker {
  readonly #now: () => number;
  #state: "closed" | "open" | "probing" = "closed";
  #generation = 0;
  #openUntil = 0;

  constructor(now: () => number) {
    this.#now = now;
  }

  /** Returns undefined when the call must not reach the store. `canProbe` false keeps the probe for a later call. */
  admit(canProbe: boolean): Admission | undefined {
    if (this.#state === "closed") {
      return { probe: false, generation: this.#generation };
    }
    if (this.#state === "open" && canProbe && this.#now() >= this.#openUntil) {
      this.#moveTo("probing");
      return { probe: true, generation: this.#generation };
    }
    return undefined;
  }

  succeed(admission: Admission): void {
    if (admission.probe && admission.generation === this.#generation) {
      this.#moveTo("closed");
    }
  }

  /** Returns true when the failure opened the circuit. */
  fail(admission: Admission): boolean {
    if (admission.generation !== this.#generation) {
      return false;
    }
    this.#moveTo("open");
    this.#openUntil = this.#now() + COOL_DOWN_MS;
    return true;
  }

  #moveTo(state: "closed" | "open" | "probing"): void {
    this.#state = state;
    this.#generation++;
  }
}

function throttle(onUnavailable: () => void, now: () => number): () => void {
  let lastAlertAt = -Infinity;
  return () => {
    const at = now();
    if (at - lastAlertAt < ALERT_INTERVAL_MS) {
      return;
    }
    lastAlertAt = at;
    try {
      onUnavailable();
    } catch {
      // The error may quote application data, so only the fact is reported.
      process.emitWarning("egide: onUnavailable threw", { code: "EGIDE_ALERT_FAILED" });
    }
  };
}

function parseStore(store: unknown): void {
  const record = store as Record<string, unknown> | null;
  if (typeof store !== "object" || record === null || !STORE_METHODS.every((method) => typeof record[method] === "function")) {
    throw new Error(`egide: store must implement ${STORE_METHODS.join(", ")}`);
  }
}

function parseOptions(options: StoreGuardOptions): Required<StoreGuardOptions> {
  const input: unknown = options;
  if (typeof input !== "object" || input === null) {
    throw new Error("egide: store guard options must be an object");
  }
  const { timeoutMs, onUnavailable, now = performance.now.bind(performance) } = options;
  if (typeof timeoutMs !== "number" || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new Error("egide: timeoutMs must be a positive integer");
  }
  if (timeoutMs > MAX_TIMEOUT_MS) {
    throw new Error(`egide: timeoutMs must be at most ${String(MAX_TIMEOUT_MS)}`);
  }
  if (typeof onUnavailable !== "function") {
    throw new Error("egide: onUnavailable must be a function");
  }
  if (typeof now !== "function") {
    throw new Error("egide: now must be a function");
  }
  return { timeoutMs, onUnavailable, now };
}
