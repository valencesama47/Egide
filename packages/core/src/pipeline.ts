import { randomUUID } from "node:crypto";
import { hashActor, hashIp } from "./hash.js";
import { validateInput, type BodyResult, type InputCheck, type InputFailure } from "./input.js";
import { ipRateKey, resolveClientIp } from "./ip.js";
import { createSafeLog, type LogEvent } from "./logger.js";
import type { OnStoreFailure, ResolvedCoreOptions, ResolvedRateLimit } from "./options.js";
import {
  emptyOutcome,
  errorOutcome,
  jsonOutcome,
  rateLimitedOutcome,
  unavailableOutcome,
  type Outcome,
} from "./outcome.js";
import { readReply } from "./reply.js";
import type { CompiledRoute, RouteInput } from "./route.js";
import { COOL_DOWN_MS, type RequestStore, type StoreGuard, type StoreResult } from "./store/store-guard.js";
import type { Actor, Incident, Signal } from "./types.js";
import { createWarning } from "./warning.js";

/** One request as the adapter sees it, before any check. `R` is the framework's own request type. */
export interface PipelineRequest<R, U extends Actor = Actor> {
  /** Handed to `identify` as is. */
  readonly native: R;
  readonly route: CompiledRoute<U>;
  /** Socket address; undefined when the socket is already gone. */
  readonly remoteAddress: string | undefined;
  /** Raw X-Forwarded-For value or values, only read through trusted hops. */
  readonly forwardedFor: string | readonly string[] | undefined;
  /** Path parameters from the adapter's router, not validated yet. */
  readonly params: Readonly<Record<string, unknown>>;
  readonly query: Readonly<Record<string, unknown>>;
  /**
   * Called at most once, after the limits and the 401, so a request refused there never has its body
   * read. A rejection is a 500, so it is kept for faults of the application, not of the client.
   */
  readBody(): Promise<BodyResult>;
}

export interface PipelineConfig<R, U extends Actor = Actor> {
  readonly options: ResolvedCoreOptions;
  /** Receives the native request; the body is not read yet. Returns null for an anonymous caller. */
  readonly identify: (request: R) => U | null | Promise<U | null>;
  /** Built from `options.store`; its `onUnavailable` is where the adapter logs `store.unavailable`. */
  readonly storeGuard: StoreGuard;
  /** Wall clock in epoch milliseconds, for event timestamps. Default `Date.now`. */
  readonly now?: () => number;
  /** Incident id generator. Default `crypto.randomUUID`. */
  readonly randomId?: () => string;
}

export interface Pipeline<R, U extends Actor = Actor> {
  /**
   * Never rejects. A failure in application code is a 500; a store failure, or a store value of the
   * wrong type, skips limits and scores. Anything else that throws, in Egide, the store or an injected
   * callback, gives the canonical 500 and an internal.error event with the stage "pipeline".
   */
  run(request: PipelineRequest<R, U>): Promise<Outcome>;
}

type ScoredSignal = "input.invalid" | "limit.exceeded" | "access.denied";

type Caller<U> =
  | { readonly isPublic: true; readonly user: U | null }
  | { readonly isPublic: false; readonly user: U; readonly who: (ctx: { user: U; input: RouteInput }) => unknown };

interface RequestContext<R, U extends Actor> {
  readonly request: PipelineRequest<R, U>;
  readonly store: RequestStore;
  user: U | null;
  actorHash: string | undefined;
  ipHash: string | undefined;
}

// Default points. They become configurable with the 0.2 `risk` option.
const POINTS: Readonly<Record<ScoredSignal, number>> = {
  "input.invalid": 5,
  "limit.exceeded": 15,
  "access.denied": 25,
};

const HALF_LIFE_MS = 600_000;
const DAY_MS = 86_400_000;

// Rate key when the socket address is missing or not an IP: the socket is already closed, or the app
// listens on a Unix socket. resolveClientIp then returns undefined without reading X-Forwarded-For,
// whatever trustProxy is, so an app on a Unix socket behind a proxy (nginx with trustProxy: 1 too)
// puts every client in this one bucket. The adapter warns on the first such request, because the
// listening address is not known yet when routes are mounted.
const UNKNOWN_CLIENT = "unknown";

/**
 * For adapters: the seven checks of a guarded request, in a fixed order. Created once per app;
 * `run` is called for each request that matched a guarded route.
 *
 * Store keys: `ip:{ipHash}` for the IP limit, `rl:{routeId}:{actorHash | ipHash}` for route limits,
 * and the bare hash for scores. Hashes come from hash.ts, whose `actor:` and `ip:`
 * input prefixes keep an actor id and an IP from ever sharing a hash.
 */
export function createPipeline<R, U extends Actor = Actor>(config: PipelineConfig<R, U>): Pipeline<R, U> {
  const { options, identify, storeGuard, now, randomId } = parseConfig(config);
  const { mode, hashKey, trustProxy, ipLimit, mapError } = options;
  const emit = createSafeLog(options.log);
  const warnLostError = createWarning("egide: internal.error event could not be built", "EGIDE_EVENT_FAILED");
  const scoreTtlMs = options.retentionDays * DAY_MS;

  async function run(request: PipelineRequest<R, U>): Promise<Outcome> {
    try {
      const store = storeGuard.forRequest();
      return await runChecks({ request, store, user: null, actorHash: undefined, ipHash: undefined });
    } catch (error) {
      return failSafe(request, error);
    }
  }

  async function runChecks(ctx: RequestContext<R, U>): Promise<Outcome> {
    const { request } = ctx;
    const refusal = (await limitIp(ctx)) ?? (await identifyActor(ctx)) ?? (await limitRoute(ctx));
    if (refusal !== undefined) {
      return refusal;
    }
    const caller = requireUser(request.route, ctx.user);
    if (caller === undefined) {
      return errorOutcome("unauthenticated");
    }
    const checked = await readInput(ctx);
    if (!checked.ok) {
      return checked.outcome;
    }
    return (await checkWho(ctx, caller, checked.input)) ?? (await runHandler(ctx, caller.user, checked.input));
  }

  // Before identify, which may hit the database, so floods of bad tokens are slowed down too.
  async function limitIp(ctx: RequestContext<R, U>): Promise<Outcome | undefined> {
    return ipLimit === undefined ? undefined : applyLimit(ctx, "ip", `ip:${ipHashOf(ctx)}`, ipLimit, "allow");
  }

  // No isolation check: nothing isolates an actor yet, and with a network store the check would
  // cost a round trip on every identified request and eat into the time budget of the limits that
  // follow. It comes back with graduated responses, which read the score too.
  async function identifyActor(ctx: RequestContext<R, U>): Promise<Outcome | undefined> {
    try {
      const user = await identify(ctx.request.native);
      assertIdentity(user);
      ctx.user = user;
    } catch (error) {
      logInternalError(ctx, "identify", error);
      return errorOutcome("internal");
    }
    if (ctx.user !== null) {
      ctx.actorHash = hashActor(hashKey, ctx.user.id);
    }
    return undefined;
  }

  // Before validation, so invalid attempts count against the limit too.
  async function limitRoute(ctx: RequestContext<R, U>): Promise<Outcome | undefined> {
    const { routeId, limit } = ctx.request.route;
    if (limit === undefined) {
      return undefined;
    }
    return applyLimit(ctx, "route", `rl:${routeId}:${scoreActor(ctx)}`, limit, limit.onStoreFailure);
  }

  async function applyLimit(
    ctx: RequestContext<R, U>,
    name: "ip" | "route",
    key: string,
    limit: ResolvedRateLimit,
    onStoreFailure: OnStoreFailure,
  ): Promise<Outcome | undefined> {
    const hit = readHit(await ctx.store.hit(key, limit.max, limit.windowMs));
    if (hit === undefined) {
      return onStoreFailure === "refuse" ? refuseWithoutStore(ctx) : undefined;
    }
    if (hit.allowed) {
      return undefined;
    }
    await report(ctx, "limit.exceeded", "block", { limit: name });
    return mode === "enforce" ? rateLimitedOutcome(hit.retryAfterMs) : undefined;
  }

  // The store gave no usable verdict, so a route that cannot run without its limit answers 503. No
  // score is written: the store is what failed, and the caller did nothing. Retry-After is the
  // circuit breaker's cool-down, the earliest moment the store is tried again.
  function refuseWithoutStore(ctx: RequestContext<R, U>): Outcome | undefined {
    emitIncident(ctx, "store.unavailable", "refuse", 0, { limit: "route" });
    return mode === "enforce" ? unavailableOutcome(COOL_DOWN_MS) : undefined;
  }

  // Every validation failure answers the same 400, whatever the slot, so the response tells a
  // client nothing about the schema.
  async function readInput(
    ctx: RequestContext<R, U>,
  ): Promise<{ readonly ok: true; readonly input: RouteInput } | { readonly ok: false; readonly outcome: Outcome }> {
    const { request } = ctx;
    let checked: InputCheck;
    try {
      const body = await request.readBody();
      if (body.kind === "aborted") {
        // Nobody is left to answer, and a dropped connection is not a signal against the caller.
        return { ok: false, outcome: errorOutcome("invalid_input") };
      }
      checked = validateInput(request.route.schemas, { params: request.params, query: request.query, body });
    } catch (error) {
      logInternalError(ctx, "input", error);
      return { ok: false, outcome: errorOutcome("internal") };
    }
    if (checked.ok) {
      return checked;
    }
    const { issues, issueCount, unknownKeys } = checked;
    await report(ctx, "input.invalid", "log", { issues, issueCount, unknownKeys });
    return { ok: false, outcome: errorOutcome("invalid_input") };
  }

  // Only exactly true lets the request through; a throw is a 500 and never reaches the handler.
  async function checkWho(ctx: RequestContext<R, U>, caller: Caller<U>, input: RouteInput): Promise<Outcome | undefined> {
    if (caller.isPublic) {
      return undefined;
    }
    let allowed: unknown;
    try {
      allowed = await caller.who({ user: caller.user, input });
    } catch (error) {
      logInternalError(ctx, "who", error);
      return errorOutcome("internal");
    }
    if (allowed === true) {
      return undefined;
    }
    await report(ctx, "access.denied", "log");
    return errorOutcome("not_found");
  }

  async function runHandler(ctx: RequestContext<R, U>, user: U | null, input: RouteInput): Promise<Outcome> {
    let result: unknown;
    try {
      result = await ctx.request.route.handler({ user, input });
    } catch (error) {
      return mapHandlerError(ctx, error);
    }
    // Apart from the call above: a result Egide cannot send is a bug, which mapError must not see.
    try {
      return toOutcome(result);
    } catch (error) {
      logInternalError(ctx, "handler", error);
      return errorOutcome("internal");
    }
  }

  // Only handler errors are mapped: one from who or identify could then tell a refusal apart from a
  // missing record. A mapped error is business flow and logs nothing; anything mapError cannot turn
  // into a 4xx logs the handler error, then why the mapping failed.
  function mapHandlerError(ctx: RequestContext<R, U>, error: unknown): Outcome {
    if (mapError === undefined) {
      logInternalError(ctx, "handler", error);
      return errorOutcome("internal");
    }
    let mapped: Outcome | undefined;
    try {
      mapped = toMappedOutcome(mapError(error));
    } catch (mapperError) {
      logInternalError(ctx, "handler", error);
      logInternalError(ctx, "mapError", mapperError);
      return errorOutcome("internal");
    }
    if (mapped !== undefined) {
      return mapped;
    }
    logInternalError(ctx, "handler", error);
    return errorOutcome("internal");
  }

  async function report(
    ctx: RequestContext<R, U>,
    signal: ScoredSignal,
    action: "log" | "block",
    details?: Pick<Incident, "limit"> | InputFailure,
  ): Promise<void> {
    const scored = await ctx.store.addScore(scoreActor(ctx), POINTS[signal], HALF_LIFE_MS, scoreTtlMs);
    emitIncident(ctx, signal, action, scored.ok ? readScore(scored.value) : 0, details);
  }

  function emitIncident(
    ctx: RequestContext<R, U>,
    signal: Signal,
    action: Incident["action"],
    score: number,
    details?: Pick<Incident, "limit"> | InputFailure,
  ): void {
    emit({
      type: "incident",
      id: randomId(),
      at: timestamp(),
      route: ctx.request.route.routeId,
      actorHash: scoreActor(ctx),
      signal,
      score,
      action,
      mode,
      ...details,
    });
  }

  function logInternalError(
    ctx: RequestContext<R, U>,
    stage: Extract<LogEvent, { type: "internal.error" }>["stage"],
    error: unknown,
  ): void {
    emit({ type: "internal.error", at: timestamp(), route: ctx.request.route.routeId, stage, error });
  }

  // The adapter gets a response whatever failed; the event is best effort, since the clock or the
  // request itself may be what threw. A failure of log is already handled by emit.
  function failSafe(request: PipelineRequest<R, U>, error: unknown): Outcome {
    try {
      emit({ type: "internal.error", at: timestamp(), route: request.route.routeId, stage: "pipeline", error });
    } catch {
      warnLostError();
    }
    return errorOutcome("internal");
  }

  // A broken injected clock must not make run() reject: the timestamp falls back to the system clock.
  function timestamp(): string {
    const date = new Date(now());
    return (Number.isNaN(date.getTime()) ? new Date() : date).toISOString();
  }

  // Anonymous callers are scored and limited by IP, identified ones by account.
  function scoreActor(ctx: RequestContext<R, U>): string {
    return ctx.actorHash ?? ipHashOf(ctx);
  }

  function ipHashOf(ctx: RequestContext<R, U>): string {
    if (ctx.ipHash === undefined) {
      const { remoteAddress, forwardedFor } = ctx.request;
      const ip = resolveClientIp(remoteAddress, forwardedFor, trustProxy);
      ctx.ipHash = hashIp(hashKey, ip === undefined ? UNKNOWN_CLIENT : ipRateKey(ip));
    }
    return ctx.ipHash;
  }

  return { run };
}

// No signal and no points: being anonymous is not an anomaly.
function requireUser<U extends Actor>(route: CompiledRoute<U>, user: U | null): Caller<U> | undefined {
  if (route.isPublic) {
    return { isPublic: true, user };
  }
  return user === null ? undefined : { isPublic: false, user, who: route.who };
}

function toOutcome(result: unknown): Outcome {
  if (result === undefined) {
    return emptyOutcome(204);
  }
  const branded = readReply(result);
  if (branded === undefined) {
    return jsonOutcome(200, result);
  }
  if (branded.kind === "notFound") {
    return errorOutcome("not_found");
  }
  return branded.body === undefined
    ? emptyOutcome(branded.status, branded.headers)
    : jsonOutcome(branded.status, branded.body, branded.headers);
}

// Undefined keeps the 500. Throws for any other result that is not notFound() or a 4xx reply: a 404
// must come from notFound() to stay identical to an unknown route, and a 2xx or 5xx would hide the
// failure. A promise means an async mapper; its rejection is caught so it cannot crash the process.
function toMappedOutcome(mapped: unknown): Outcome | undefined {
  if (mapped === undefined) {
    return undefined;
  }
  if (isThenable(mapped)) {
    mapped.then(undefined, () => undefined);
    throw new Error("egide: mapError must be synchronous");
  }
  let outcome: Outcome | undefined;
  try {
    const branded = readReply(mapped);
    if (branded?.kind === "notFound") {
      return errorOutcome("not_found");
    }
    if (branded !== undefined && branded.status >= 400 && branded.status <= 499 && branded.status !== 404) {
      outcome = toOutcome(branded);
    }
  } catch (cause) {
    // readReply and toOutcome speak of the handler; the event must point at mapError.
    throw new Error("egide: mapError returned an invalid reply", { cause });
  }
  if (outcome === undefined) {
    throw new Error("egide: mapError must return notFound(), a reply with a 4xx status other than 404, or undefined");
  }
  return outcome;
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

// identify may come from JavaScript, and a user without a string id would hash as "undefined" and
// share one score and one limit with every other broken user.
function assertIdentity(value: unknown): asserts value is Actor | null {
  if (value === null) {
    return;
  }
  const id: unknown = typeof value === "object" ? (value as { id?: unknown }).id : undefined;
  if (typeof id !== "string" || id === "") {
    throw new TypeError("egide: identify must return null or an object with a non-empty string id");
  }
}

// Store values may come from a third-party store written in JavaScript. Only a boolean verdict is
// trusted; anything else fails open, like a store that is down. A truthy string or number is refused
// too, so "false" cannot let a request through by coercion.
function readHit(result: StoreResult<unknown>): { allowed: boolean; retryAfterMs: number } | undefined {
  if (!result.ok || typeof result.value !== "object" || result.value === null) {
    return undefined;
  }
  const { allowed, retryAfterMs } = result.value as { allowed?: unknown; retryAfterMs?: unknown };
  if (typeof allowed !== "boolean") {
    return undefined;
  }
  // rateLimitedOutcome turns a retry of 0 into Retry-After: 1.
  return { allowed, retryAfterMs: isFiniteNumber(retryAfterMs) ? retryAfterMs : 0 };
}

// Rounded to two decimals: decay gives long fractions that carry no information in a log.
function readScore(value: unknown): number {
  return isFiniteNumber(value) ? Math.round(value * 100) / 100 : 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parseConfig<R, U extends Actor>(config: PipelineConfig<R, U>): Required<PipelineConfig<R, U>> {
  const { options, identify, storeGuard, now = Date.now, randomId = randomUUID } = config;
  if (typeof identify !== "function") {
    throw new Error("egide: identify must be a function");
  }
  if (typeof now !== "function" || typeof randomId !== "function") {
    throw new Error("egide: now and randomId must be functions");
  }
  return { options, identify, storeGuard, now, randomId };
}
