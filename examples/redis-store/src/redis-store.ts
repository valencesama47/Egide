import type { HitResult, Store } from "@egide-js/core";
import type { Redis } from "ioredis";

export interface RedisStoreOptions {
  /** Put in front of every key, to share a Redis server with other data. Default "egide:". */
  prefix?: string;
}

// Every script reads the clock of the Redis server, not of the Node.js process: with several
// processes, their clocks differ, and a limit needs one time for everybody.
//
// GCRA, as MemoryStore does it. The key holds the theoretical arrival time in microseconds, written
// with %.0f because tostring() turns a number this large into an exponent and loses digits. Reply
// numbers are whole milliseconds: Redis truncates a Lua number to an integer in a reply.
const HIT = `
local max = tonumber(ARGV[1])
local window = tonumber(ARGV[2]) * 1000
local interval = window / max
local time = redis.call('TIME')
local now = time[1] * 1000000 + time[2]
local tat = tonumber(redis.call('GET', KEYS[1]))
if tat == nil or tat < now then
  tat = now
end
local excess = tat - now - (window - interval)
if excess > 0 then
  return { 0, math.ceil(excess / 1000) }
end
local nextTat = tat + interval
redis.call('SET', KEYS[1], string.format('%.0f', math.ceil(nextTat)), 'PX', math.ceil((nextTat - now) / 1000))
return { 1, 0 }
`;

// The key holds "score:timestamp". It expires when the score has decayed to 1 or at the ttl, whichever
// comes first, so nothing has to sweep it. Replies are strings: a Lua float would be truncated.
const ADD_SCORE = `
local points = tonumber(ARGV[1])
local halfLife = tonumber(ARGV[2])
local ttl = tonumber(ARGV[3])
local time = redis.call('TIME')
local now = time[1] * 1000 + math.floor(time[2] / 1000)
local score = points
local raw = redis.call('GET', KEYS[1])
if raw then
  local previous, at = string.match(raw, '^(.-):(.+)$')
  score = tonumber(previous) * 0.5 ^ (math.max(0, now - tonumber(at)) / halfLife) + points
end
if score <= 1 then
  redis.call('DEL', KEYS[1])
  return '0'
end
local life = math.min(ttl, halfLife * math.log(score) / math.log(2))
local text = string.format('%.17g', score)
redis.call('SET', KEYS[1], text .. ':' .. string.format('%.0f', now), 'PX', math.max(1, math.ceil(life)))
return text
`;

const GET_SCORE = `
local halfLife = tonumber(ARGV[1])
local raw = redis.call('GET', KEYS[1])
if not raw then
  return '0'
end
local time = redis.call('TIME')
local now = time[1] * 1000 + math.floor(time[2] / 1000)
local previous, at = string.match(raw, '^(.-):(.+)$')
local score = tonumber(previous) * 0.5 ^ (math.max(0, now - tonumber(at)) / halfLife)
if score <= 1 then
  return '0'
end
return string.format('%.17g', score)
`;

// A shorter isolation never cuts a running one short. PTTL is -2 for a missing key.
const ISOLATE = `
local ttl = math.ceil(tonumber(ARGV[1]))
if redis.call('PTTL', KEYS[1]) < ttl then
  redis.call('SET', KEYS[1], '1', 'PX', ttl)
end
return 1
`;

/**
 * Store on Redis 7 or later, for an app that runs on several processes. Each method is one round
 * trip, as the time budget of a request (`storeTimeoutMs`, 50 ms) leaves no room for more, and each
 * script runs atomically on the server.
 *
 * Every call rejects when Redis does, which is what Egide expects: it opens its circuit breaker and
 * goes on without limits, or refuses on the routes that ask for it.
 *
 * This is a starting point, not a published package. Scripts are sent with EVAL; a busy server saves
 * bandwidth with SCRIPT LOAD and EVALSHA, which ioredis wraps in `defineCommand`.
 */
export class RedisStore implements Store {
  readonly #redis: Redis;
  readonly #prefix: string;

  constructor(redis: Redis, options: RedisStoreOptions = {}) {
    this.#redis = redis;
    this.#prefix = options.prefix ?? "egide:";
  }

  async hit(key: string, max: number, windowMs: number): Promise<HitResult> {
    // The key is used as Egide built it, behind a fixed prefix. Hashing or shortening it would merge
    // or split limits.
    const reply = await this.#redis.eval(HIT, 1, `${this.#prefix}${key}`, max, windowMs);
    if (!Array.isArray(reply) || typeof reply[0] !== "number" || typeof reply[1] !== "number") {
      throw new TypeError("redis store: unexpected reply to hit");
    }
    return { allowed: reply[0] === 1, retryAfterMs: reply[1] };
  }

  async addScore(actor: string, points: number, halfLifeMs: number, ttlMs: number): Promise<number> {
    const reply = await this.#redis.eval(ADD_SCORE, 1, `${this.#prefix}score:${actor}`, points, halfLifeMs, ttlMs);
    return parseScore(reply);
  }

  async getScore(actor: string, halfLifeMs: number): Promise<number> {
    return parseScore(await this.#redis.eval(GET_SCORE, 1, `${this.#prefix}score:${actor}`, halfLifeMs));
  }

  async isolate(actor: string, ttlMs: number): Promise<void> {
    await this.#redis.eval(ISOLATE, 1, `${this.#prefix}isolated:${actor}`, ttlMs);
  }

  async isIsolated(actor: string): Promise<boolean> {
    return (await this.#redis.exists(`${this.#prefix}isolated:${actor}`)) === 1;
  }
}

function parseScore(reply: unknown): number {
  const score = typeof reply === "string" ? Number(reply) : Number.NaN;
  if (!Number.isFinite(score)) {
    throw new TypeError("redis store: unexpected reply to a score");
  }
  return score;
}
