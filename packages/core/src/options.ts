import { parseDuration } from "./duration.js";
import { parseTrustProxy, type ProxyTrust, type TrustProxy } from "./ip.js";
import { createJsonLogger, type LogWriter } from "./logger.js";
import type { NotFound, Reply } from "./reply.js";
import { parseStore } from "./store/store-shape.js";
import type { Duration, Mode, Store } from "./types.js";

export interface RateLimit {
  max: number;
  per: Duration;
}

export interface ResolvedRateLimit {
  max: number;
  windowMs: number;
}

/** What a route does when the store gives no verdict: let the request through, or answer 503. */
export type OnStoreFailure = "allow" | "refuse";

export interface RouteLimit extends RateLimit {
  /** Default "allow". Not available on `ipLimit`: it covers every route, so refusing would take the whole API down. */
  onStoreFailure?: OnStoreFailure;
}

export interface ResolvedRouteLimit extends ResolvedRateLimit {
  onStoreFailure: OnStoreFailure;
}

/**
 * Turns an error thrown by a handler into a response: notFound(), a reply() with a 4xx status other
 * than 404, or undefined to keep the 500. Synchronous.
 */
export type MapError = (error: unknown) => Reply | NotFound | undefined;

/** Options shared by every adapter. Adapters extend this interface with their framework-specific options. */
export interface CoreOptions {
  mode: Mode;
  store: Store;
  hashKey: string;
  trustProxy: TrustProxy;
  /** Budget for all store calls of one request, in milliseconds. Default 50. */
  storeTimeoutMs?: number;
  /** Default 30. */
  retentionDays?: number;
  ipLimit?: RateLimit;
  /** Maximum request body size in bytes. Default 102400. */
  bodyLimit?: number;
  /** Receives every event. Default: one JSON line per event on stdout. */
  log?: LogWriter;
  /** Only sees errors thrown by handlers, never by identify, who or a schema. */
  mapError?: MapError;
}

export interface ResolvedCoreOptions {
  mode: Mode;
  store: Store;
  hashKey: string;
  trustProxy: ProxyTrust;
  storeTimeoutMs: number;
  retentionDays: number;
  ipLimit: ResolvedRateLimit | undefined;
  bodyLimit: number;
  log: LogWriter;
  mapError: MapError | undefined;
}

// A record rather than a list, so that an option added to CoreOptions cannot be forgotten here.
const CORE_OPTIONS: Readonly<Record<keyof CoreOptions, true>> = {
  mode: true,
  store: true,
  hashKey: true,
  trustProxy: true,
  storeTimeoutMs: true,
  retentionDays: true,
  ipLimit: true,
  bodyLimit: true,
  log: true,
  mapError: true,
};

const MIN_HASH_KEY_BYTES = 32;
// Random keys have far more distinct characters (nearly all 16 for the 64 characters of
// `openssl rand -hex 32`); a key below this was typed by hand, such as "k".repeat(32).
const MIN_HASH_KEY_DISTINCT_CHARS = 10;
// Words found in the placeholders of example files. Keys from `openssl rand -hex 32` cannot contain them.
const PLACEHOLDER_WORDS = ["change", "example", "placeholder", "replace", "secret", "default"] as const;
const GENERATE_HINT = "generate one with: openssl rand -hex 32";

const DEFAULTS = { storeTimeoutMs: 50, retentionDays: 30, bodyLimit: 102_400 } as const;

// A store budget above 10 s would hold requests open, and ten years of retention is past any sane policy.
const MAX_STORE_TIMEOUT_MS = 10_000;
const MAX_RETENTION_DAYS = 3_650;
// Egide buffers the whole body before validation, so the limit is also a memory bound per request.
const MAX_BODY_LIMIT = 104_857_600;

/**
 * Validates the framework-independent options and fills in defaults. Throws at startup on the first
 * invalid option. Runtime checks matter here because JavaScript callers get no type errors. Unknown
 * options are refused, so a typo such as `ipLimits` cannot silently drop a limit: an adapter passes
 * the names of its own options in `adapterOptions` and validates them itself.
 */
export function resolveCoreOptions(options: CoreOptions, adapterOptions: readonly string[] = []): ResolvedCoreOptions {
  const input: unknown = options;
  if (!isRecord(input)) {
    throw new Error("egide: options must be an object");
  }
  const known = [...Object.keys(CORE_OPTIONS), ...adapterOptions];
  const unknownKey = Object.keys(input).find((key) => !known.includes(key));
  if (unknownKey !== undefined) {
    throw new Error(`egide: unknown option "${unknownKey}", expected one of ${known.join(", ")}`);
  }
  return {
    mode: parseMode(input.mode),
    store: parseStore(input.store),
    hashKey: parseHashKey(input.hashKey),
    trustProxy: parseTrustProxy(input.trustProxy),
    storeTimeoutMs: parseOptionalPositiveInteger(
      input.storeTimeoutMs,
      "storeTimeoutMs",
      DEFAULTS.storeTimeoutMs,
      MAX_STORE_TIMEOUT_MS,
    ),
    retentionDays: parseOptionalPositiveInteger(
      input.retentionDays,
      "retentionDays",
      DEFAULTS.retentionDays,
      MAX_RETENTION_DAYS,
    ),
    ipLimit: input.ipLimit === undefined ? undefined : resolveRateLimit(input.ipLimit, "ipLimit"),
    bodyLimit: parseOptionalPositiveInteger(input.bodyLimit, "bodyLimit", DEFAULTS.bodyLimit, MAX_BODY_LIMIT),
    log: parseLog(input.log),
    mapError: parseMapError(input.mapError),
  };
}

/** Validates a `{ max, per }` limit. `name` only appears in error messages, for example "ipLimit". */
export function resolveRateLimit(value: unknown, name: string): ResolvedRateLimit {
  return parseRateLimit(value, name, ["max", "per"], "max and per");
}

/** Validates the `limit` rule of a route: `{ max, per }` and `onStoreFailure`. */
export function resolveRouteLimit(value: unknown, name: string): ResolvedRouteLimit {
  const limit = parseRateLimit(value, name, ["max", "per", "onStoreFailure"], "max, per or onStoreFailure");
  const { onStoreFailure = "allow" } = value as { onStoreFailure?: unknown };
  if (onStoreFailure !== "allow" && onStoreFailure !== "refuse") {
    throw new Error(`egide: ${name}.onStoreFailure must be "allow" or "refuse"`);
  }
  return { ...limit, onStoreFailure };
}

function parseRateLimit(value: unknown, name: string, keys: readonly string[], expected: string): ResolvedRateLimit {
  if (!isRecord(value)) {
    throw new Error(`egide: ${name} must be an object with max and per`);
  }
  const unknownKey = Object.keys(value).find((key) => !keys.includes(key));
  if (unknownKey !== undefined) {
    throw new Error(`egide: ${name} has an unknown key "${unknownKey}", expected ${expected}`);
  }
  return {
    max: parsePositiveInteger(value.max, `${name}.max`),
    windowMs: parseDuration(value.per, `${name}.per`),
  };
}

function parseMode(value: unknown): Mode {
  if (value !== "observe" && value !== "enforce") {
    throw new Error('egide: mode must be "observe" or "enforce"');
  }
  return value;
}

function parseHashKey(value: unknown): string {
  if (typeof value !== "string" || Buffer.byteLength(value, "utf8") < MIN_HASH_KEY_BYTES) {
    throw new Error(`egide: hashKey must be a string of at least ${String(MIN_HASH_KEY_BYTES)} bytes`);
  }
  // The messages never quote the key: startup errors end up in logs.
  if (new Set(value).size < MIN_HASH_KEY_DISTINCT_CHARS) {
    throw new Error(
      `egide: hashKey has fewer than ${String(MIN_HASH_KEY_DISTINCT_CHARS)} distinct characters, ${GENERATE_HINT}`,
    );
  }
  const lower = value.toLowerCase();
  const word = PLACEHOLDER_WORDS.find((placeholder) => lower.includes(placeholder));
  if (word !== undefined) {
    throw new Error(`egide: hashKey contains the placeholder word "${word}", ${GENERATE_HINT}`);
  }
  return value;
}

function parseLog(value: unknown): LogWriter {
  if (value === undefined) {
    return createJsonLogger();
  }
  if (typeof value !== "function") {
    throw new Error("egide: log must be a function");
  }
  return value as LogWriter;
}

function parseMapError(value: unknown): MapError | undefined {
  if (value !== undefined && typeof value !== "function") {
    throw new Error("egide: mapError must be a function");
  }
  return value as MapError | undefined;
}

function parseOptionalPositiveInteger(value: unknown, name: string, fallback: number, max?: number): number {
  return value === undefined ? fallback : parsePositiveInteger(value, name, max);
}

function parsePositiveInteger(value: unknown, name: string, max?: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`egide: ${name} must be a positive integer`);
  }
  if (max !== undefined && value > max) {
    throw new Error(`egide: ${name} must be at most ${String(max)}`);
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
