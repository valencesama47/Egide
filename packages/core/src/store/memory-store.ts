import type { HitResult, Store } from "../types.js";

export interface MemoryStoreOptions {
  /** Total number of keys across rate counters, scores and isolations. Default 100 000. */
  maxKeys?: number;
  /** Clock in milliseconds, for tests. Default: a monotonic clock in epoch milliseconds. */
  now?: () => number;
}

interface CounterEntry {
  /** Theoretical arrival time of GCRA: when the key has no debt left. The entry is dead from then on. */
  readonly tat: number;
}

interface ScoreEntry {
  readonly score: number;
  readonly at: number;
  /**
   * When the entry stops counting: the moment the score decays to 1, or the ttl, whichever comes
   * first. Sweeping is one comparison, and with the same half-life on every call the smallest deadAt
   * is also the smallest current score, which is what eviction looks for.
   */
  readonly deadAt: number;
}

interface IsolationEntry {
  readonly until: number;
}

const DEFAULT_MAX_KEYS = 100_000;
// V8 caps a Map at 2^24 entries; staying well below keeps Map.set from throwing.
const MAX_KEYS = 10_000_000;
const MIN_KEYS = 2;

// Entries checked for expiry on each write. Each write adds at most one key, so visiting several
// per write walks the whole space long before it fills up with dead entries, at a fixed cost per call.
const SWEEP_STEP = 8;

// Oldest scores and isolations compared when the actor space is full. See #makeRoomForActor.
const EVICTION_SAMPLE = 16;

// performance.now() does not go back when the system clock is adjusted. A clock step back would
// otherwise stretch windows and isolations.
const monotonicNow = (): number => performance.timeOrigin + performance.now();

/**
 * In-memory `Store` for a single process. No timers: expired entries are removed when read, and a few
 * at a time on each write.
 *
 * Keys live in two spaces that share `maxKeys`: rate counters get three quarters, scores and
 * isolations one quarter. Every request writes at least one counter, while a score only exists after
 * a signal, so counters are the busy space. The split keeps an attacker who floods counters (one per
 * spoofed IP or route) from evicting scores and isolations, including their own.
 *
 * Arguments are checked on every call: a NaN or negative duration would make an entry immortal or
 * disable a limit without any sign. A bad argument is a bug in the caller, so the call rejects.
 */
export class MemoryStore implements Store {
  readonly #now: () => number;
  readonly #counterCap: number;
  readonly #actorCap: number;
  readonly #counters = new RecencyList<CounterEntry>();
  readonly #scores = new RecencyList<ScoreEntry>();
  readonly #isolations = new RecencyList<IsolationEntry>();

  constructor(options: MemoryStoreOptions = {}) {
    const input: unknown = options;
    if (typeof input !== "object" || input === null) {
      throw new Error("egide: MemoryStore options must be an object");
    }
    const unknownKey = Object.keys(input).find((key) => key !== "maxKeys" && key !== "now");
    if (unknownKey !== undefined) {
      throw new Error(`egide: unknown MemoryStore option "${unknownKey}", expected maxKeys or now`);
    }
    const { maxKeys = DEFAULT_MAX_KEYS, now = monotonicNow } = options;
    if (typeof maxKeys !== "number" || !Number.isSafeInteger(maxKeys) || maxKeys < MIN_KEYS || maxKeys > MAX_KEYS) {
      throw new Error(`egide: maxKeys must be an integer from ${String(MIN_KEYS)} to ${String(MAX_KEYS)}`);
    }
    if (typeof now !== "function") {
      throw new Error("egide: now must be a function");
    }
    this.#now = now;
    this.#actorCap = Math.ceil(maxKeys / 4);
    this.#counterCap = maxKeys - this.#actorCap;
  }

  /** Number of keys currently held, expired or not. */
  get size(): number {
    return this.#counters.size + this.#scores.size + this.#isolations.size;
  }

  hit(key: string, max: number, windowMs: number): Promise<HitResult> {
    return settle(() => {
      checkKey(key, "key");
      checkPositiveInteger(max, "max");
      checkDuration(windowMs, "windowMs");
      return this.#hit(key, max, windowMs);
    });
  }

  addScore(actor: string, points: number, halfLifeMs: number, ttlMs: number): Promise<number> {
    return settle(() => {
      checkKey(actor, "actor");
      if (typeof points !== "number" || !Number.isFinite(points) || points < 0) {
        throw new Error("egide: points must be a finite number of at least 0");
      }
      checkDuration(halfLifeMs, "halfLifeMs");
      checkDuration(ttlMs, "ttlMs");
      return this.#addScore(actor, points, halfLifeMs, ttlMs);
    });
  }

  getScore(actor: string, halfLifeMs: number): Promise<number> {
    return settle(() => {
      checkKey(actor, "actor");
      checkDuration(halfLifeMs, "halfLifeMs");
      return this.#getScore(actor, halfLifeMs);
    });
  }

  isolate(actor: string, ttlMs: number): Promise<void> {
    return settle(() => {
      checkKey(actor, "actor");
      checkDuration(ttlMs, "ttlMs");
      this.#isolate(actor, ttlMs);
    });
  }

  isIsolated(actor: string): Promise<boolean> {
    return settle(() => {
      checkKey(actor, "actor");
      return this.#isIsolated(actor);
    });
  }

  /**
   * GCRA. One request costs `interval = windowMs / max` of debt, and a key may owe at most `windowMs -
   * interval`, which is a burst of `max`. A refused request does not add debt, so a client that keeps
   * sending is let in again as soon as the debt allows it, never later.
   */
  #hit(key: string, max: number, windowMs: number): HitResult {
    const now = this.#now();
    this.#counters.sweep((entry) => !(entry.tat > now));
    const entry = this.#counters.get(key);
    const interval = windowMs / max;
    const tat = entry === undefined ? now : Math.max(entry.tat, now);
    const excess = tat - now - (windowMs - interval);
    if (entry !== undefined && excess > 0) {
      // Written back so that a client in debt that keeps sending is the last one evicted.
      this.#counters.write(key, entry);
      // Whole milliseconds, as a Redis PTTL would give, so a Retry-After computed from it does not jitter.
      return { allowed: false, retryAfterMs: Math.ceil(excess) };
    }
    if (entry === undefined && this.#counters.size >= this.#counterCap) {
      this.#counters.deleteOldest();
    }
    this.#counters.write(key, { tat: tat + interval });
    return { allowed: true, retryAfterMs: 0 };
  }

  #addScore(actor: string, points: number, halfLifeMs: number, ttlMs: number): number {
    const now = this.#now();
    this.#sweepActors(now);
    const entry = this.#scores.get(actor);
    const score = (entry === undefined ? 0 : currentScore(entry, now, halfLifeMs)) + points;
    // A score of exactly 1 has deadAt = now, so it counts as gone like anything below. Checking before
    // making room keeps a live score from being evicted for one that would be dead on arrival.
    if (!(score > 1)) {
      this.#scores.delete(actor);
      return 0;
    }
    if (entry === undefined && !this.#makeRoomForActor(now)) {
      return score;
    }
    const deadAt = Math.min(now + ttlMs, now + halfLifeMs * Math.log2(score));
    this.#scores.write(actor, { score, at: now, deadAt });
    return score;
  }

  #getScore(actor: string, halfLifeMs: number): number {
    const entry = this.#scores.get(actor);
    if (entry === undefined) {
      return 0;
    }
    const score = currentScore(entry, this.#now(), halfLifeMs);
    if (!(score > 1)) {
      this.#scores.delete(actor);
      return 0;
    }
    return score;
  }

  #isolate(actor: string, ttlMs: number): void {
    const now = this.#now();
    this.#sweepActors(now);
    const entry = this.#isolations.get(actor);
    if (entry === undefined && !this.#makeRoomForActor(now)) {
      return;
    }
    // A shorter isolation never cuts a running one short.
    const until = Math.max(entry?.until ?? now, now + ttlMs);
    this.#isolations.write(actor, { until });
  }

  #isIsolated(actor: string): boolean {
    const entry = this.#isolations.get(actor);
    if (entry === undefined) {
      return false;
    }
    if (!(entry.until > this.#now())) {
      this.#isolations.delete(actor);
      return false;
    }
    return true;
  }

  #sweepActors(now: number): void {
    this.#scores.sweep((entry) => !(entry.deadAt > now));
    this.#isolations.sweep((entry) => !(entry.until > now));
  }

  /**
   * Frees one slot in the actor space. Returns false when the new entry has to be dropped.
   *
   * An exact lowest-score eviction needs a heap keyed on deadAt, O(log n) per write plus bookkeeping
   * on every update. Instead only the EVICTION_SAMPLE least recently written scores and isolations
   * are looked at: the scores that have decayed the longest and the isolations that end first. The
   * cost per write stays fixed, and the evicted score is the lowest of the oldest ones, not
   * necessarily the lowest overall.
   *
   * The new entry is always admitted when a score can make way, even if it is lower than every
   * sampled score: refusing it would let an attacker who fills the space with high scores keep
   * other actors from ever building one up.
   *
   * Active isolations are never evicted. Known limit: a space full of active isolations drops every
   * new score and isolation until one ends. Only identified actors are isolated, so filling the space
   * takes about maxKeys / 4 accounts (25 000 by default), each one isolated.
   */
  #makeRoomForActor(now: number): boolean {
    if (this.#scores.size + this.#isolations.size < this.#actorCap) {
      return true;
    }
    const ended = this.#isolations.findOldest(EVICTION_SAMPLE, (entry) => !(entry.until > now));
    if (ended !== undefined) {
      this.#isolations.delete(ended);
      return true;
    }
    const lowest = this.#scores.minOldest(EVICTION_SAMPLE, (entry) => entry.deadAt);
    if (lowest === undefined) {
      return false;
    }
    this.#scores.delete(lowest);
    return true;
  }
}

// s = s0 * 0.5^(dt / T). dt is clamped so a clock that goes back cannot raise a score.
function currentScore(entry: ScoreEntry, now: number, halfLifeMs: number): number {
  if (!(entry.deadAt > now)) {
    return 0;
  }
  return entry.score * 0.5 ** (Math.max(0, now - entry.at) / halfLifeMs);
}

// The executor turns a validation error into a rejection, as callers of an async store expect.
function settle<T>(run: () => T): Promise<T> {
  return new Promise((resolve) => {
    resolve(run());
  });
}

function checkKey(value: unknown, name: string): void {
  if (typeof value !== "string") {
    throw new Error(`egide: ${name} must be a string`);
  }
}

function checkPositiveInteger(value: unknown, name: string): void {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`egide: ${name} must be a positive integer`);
  }
}

function checkDuration(value: unknown, name: string): void {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`egide: ${name} must be a positive finite number`);
  }
}

interface ListNode<V> {
  readonly key: string;
  value: V;
  prev: ListNode<V> | undefined;
  next: ListNode<V> | undefined;
}

/**
 * Keys in write order, oldest first, with O(1) lookup, rewrite, delete and eviction.
 *
 * Ordering a plain Map by deleting and reinserting a key on each write is O(n) in V8: the deleted
 * copy stays in the bucket chain until the next rehash, so a key written over and over makes every
 * lookup walk a growing chain. Here a key enters the Map once; a rewrite updates its node and moves
 * it to the tail with pointer swaps. Nothing holds a Map iterator, so V8 can shrink the table after
 * a wave of deletes.
 */
class RecencyList<V> {
  readonly #index = new Map<string, ListNode<V>>();
  #head: ListNode<V> | undefined;
  #tail: ListNode<V> | undefined;
  // Next node the sweep looks at; undefined restarts it from the head.
  #cursor: ListNode<V> | undefined;

  get size(): number {
    return this.#index.size;
  }

  get(key: string): V | undefined {
    return this.#index.get(key)?.value;
  }

  /** Stores the value and makes the key the most recently written. */
  write(key: string, value: V): void {
    const node = this.#index.get(key);
    if (node === undefined) {
      const added: ListNode<V> = { key, value, prev: undefined, next: undefined };
      this.#index.set(key, added);
      this.#append(added);
      return;
    }
    node.value = value;
    if (node !== this.#tail) {
      this.#unlink(node);
      this.#append(node);
    }
  }

  delete(key: string): void {
    const node = this.#index.get(key);
    if (node !== undefined) {
      this.#unlink(node);
      this.#index.delete(key);
    }
  }

  deleteOldest(): void {
    if (this.#head !== undefined) {
      this.delete(this.#head.key);
    }
  }

  /** Key of the first of the `limit` oldest entries that matches. */
  findOldest(limit: number, matches: (value: V) => boolean): string | undefined {
    let node = this.#head;
    for (let seen = 0; node !== undefined && seen < limit; seen++, node = node.next) {
      if (matches(node.value)) {
        return node.key;
      }
    }
    return undefined;
  }

  /** Key of the entry with the smallest rank among the `limit` oldest; the oldest wins a tie. */
  minOldest(limit: number, rank: (value: V) => number): string | undefined {
    let lowest: ListNode<V> | undefined;
    let node = this.#head;
    for (let seen = 0; node !== undefined && seen < limit; seen++, node = node.next) {
      if (lowest === undefined || rank(node.value) < rank(lowest.value)) {
        lowest = node;
      }
    }
    return lowest?.key;
  }

  /** Checks up to SWEEP_STEP entries from where the last sweep stopped and deletes the expired ones. */
  sweep(isExpired: (value: V) => boolean): void {
    let node = this.#cursor ?? this.#head;
    for (let step = 0; node !== undefined && step < SWEEP_STEP; step++) {
      const next = node.next;
      if (isExpired(node.value)) {
        this.delete(node.key);
      }
      node = next;
    }
    this.#cursor = node;
  }

  #append(node: ListNode<V>): void {
    node.prev = this.#tail;
    node.next = undefined;
    if (this.#tail === undefined) {
      this.#head = node;
    } else {
      this.#tail.next = node;
    }
    this.#tail = node;
  }

  #unlink(node: ListNode<V>): void {
    // The sweep must not resume from a node that has left the list or moved to the tail.
    if (this.#cursor === node) {
      this.#cursor = node.next;
    }
    if (node.prev === undefined) {
      this.#head = node.next;
    } else {
      node.prev.next = node.next;
    }
    if (node.next === undefined) {
      this.#tail = node.prev;
    } else {
      node.next.prev = node.prev;
    }
    node.prev = undefined;
    node.next = undefined;
  }
}
