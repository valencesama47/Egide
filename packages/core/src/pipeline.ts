import { randomUUID } from "node:crypto";
import { hashActor, hashIp } from "./hash.js";
import { validateInput, type BodyResult, type InputCheck, type InputFailure } from "./input.js";
import { ipRateKey, resolveClientIp } from "./ip.js";
import type { LogEvent } from "./logger.js";
import type { ResolvedCoreOptions, ResolvedRateLimit } from "./options.js";
import { emptyOutcome, errorOutcome, jsonOutcome, rateLimitedOutcome, type Outcome } from "./outcome.js";
import { readReply } from "./reply.js";
import type { CompiledRoute, RouteInput } from "./route.js";
import type { RequestStore, StoreGuard, StoreResult } from "./store/store-guard.js";
import type { Actor } from "./types.js";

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
  /** Called at most once, after the limits and the 401, so a request refused there never has its body read. Must not reject. */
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
  /** Set before readBody is called, so a 500 from the safety net knows whether to close the connection. */
  bodyRead: boolean;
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
// puts every client in this one bucket. The adapter warns about that setup at startup.
const UNKNOWN_CLIENT = "unknown";

// One warning a minute at most: a log callback that always fails would otherwise warn on every request.
const LOG_WARNING_INTERVAL_MS = 60_000;

/**
 * For adapters: the seven checks of a guarded request, in a fixed order. Created once per app;
 * `run` is called for each request that matched a guarded route.
 *
 * Store keys: `ip:{ipHash}` for the IP limit, `rl:{routeId}:{actorHash | ipHash}` for route limits,
 * and the bare hash for scores and isolations. Hashes come from hash.ts, whose `actor:` and `ip:`
 * input prefixes keep an actor id and an IP from ever sharing a hash.
 */
export function createPipeline<R, U extends Actor = Actor>(config: PipelineConfig<R, U>): Pipeline<R, U> {
  const { options, identify, storeGuard, now, randomId } = parseConfig(config);
  const { mode, hashKey, trustProxy, ipLimit } = options;
  // Typed as returning unknown: an async function passed from JavaScript returns a promise despite the void type.
  const log: (event: LogEvent) => unknown = options.log;
  const scoreTtlMs = options.retentionDays * DAY_MS;
  let lastLogWarningAt = -Infinity;

  async function run(request: PipelineRequest<R, U>): Promise<Outcome> {
    let ctx: RequestContext<R, U> | undefined;
    try {
      const store = storeGuard.forRequest();
      ctx = { request, store, user: null, actorHash: undefined, ipHash: undefined, bodyRead: false };
      return await runChecks(ctx);
    } catch (error) {
      return failSafe(request, error, ctx?.bodyRead === true);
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
      return errorOutcome("unauthenticated", false);
    }
    const checked = await readInput(ctx);
    if (!checked.ok) {
      return checked.outcome;
    }
    return (await checkWho(ctx, caller, checked.input)) ?? (await runHandler(ctx, caller.user, checked.input));
  }

  // Before identify, which may hit the database, so floods of bad tokens are slowed down too.
  async function limitIp(ctx: RequestContext<R, U>): Promise<Outcome | undefined> {
    return ipLimit === undefined ? undefined : applyLimit(ctx, `ip:${ipHashOf(ctx)}`, ipLimit);
  }

  // In 0.1 nothing calls isolate(), but an isolation written by a later version sharing the
  // store is still honored. Only identified actors are ever isolated. Observe mode skips the check:
  // it never blocks an isolated actor, and the incident is logged once, when the isolation would be
  // decided, not on every request after. The score is not read before 0.2, which acts on it.
  async function identifyActor(ctx: RequestContext<R, U>): Promise<Outcome | undefined> {
    try {
      const user = await identify(ctx.request.native);
      assertIdentity(user);
      ctx.user = user;
    } catch (error) {
      logInternalError(ctx, "identify", error);
      return errorOutcome("internal", false);
    }
    if (ctx.user === null) {
      return undefined;
    }
    const actorHash = hashActor(hashKey, ctx.user.id);
    ctx.actorHash = actorHash;
    if (mode !== "enforce") {
      return undefined;
    }
    const isolated = await ctx.store.isIsolated(actorHash);
    // Only a real true isolates: a store answering anything else fails open, as when it is down.
    return isolated.ok && (isolated.value as unknown) === true ? errorOutcome("forbidden", false) : undefined;
  }

  // Before validation, so invalid attempts count against the limit too.
  async function limitRoute(ctx: RequestContext<R, U>): Promise<Outcome | undefined> {
    const { routeId, limit } = ctx.request.route;
    return limit === undefined ? undefined : applyLimit(ctx, `rl:${routeId}:${scoreActor(ctx)}`, limit);
  }

  async function applyLimit(ctx: RequestContext<R, U>, key: string, limit: ResolvedRateLimit): Promise<Outcome | undefined> {
    const hit = readHit(await ctx.store.hit(key, limit.windowMs));
    if (hit === undefined || hit.count <= limit.max) {
      return undefined;
    }
    await report(ctx, "limit.exceeded", "block");
    return mode === "enforce" ? rateLimitedOutcome(hit.resetMs) : undefined;
  }

  // Every validation failure answers the same 400, whatever the slot, so the response tells a
  // client nothing about the schema.
  async function readInput(
    ctx: RequestContext<R, U>,
  ): Promise<{ readonly ok: true; readonly input: RouteInput } | { readonly ok: false; readonly outcome: Outcome }> {
    const { request } = ctx;
    let checked: InputCheck;
    try {
      ctx.bodyRead = true;
      const body = await request.readBody();
      checked = await validateInput(request.route.schemas, { params: request.params, query: request.query, body });
    } catch (error) {
      logInternalError(ctx, "input", error);
      return { ok: false, outcome: errorOutcome("internal", true) };
    }
    if (checked.ok) {
      return checked;
    }
    await report(ctx, "input.invalid", "log", checked);
    return { ok: false, outcome: errorOutcome("invalid_input", true) };
  }

  // Only exactly true lets the request through (F04); a throw is a 500 and never reaches the handler (N03).
  async function checkWho(ctx: RequestContext<R, U>, caller: Caller<U>, input: RouteInput): Promise<Outcome | undefined> {
    if (caller.isPublic) {
      return undefined;
    }
    let allowed: unknown;
    try {
      allowed = await caller.who({ user: caller.user, input });
    } catch (error) {
      logInternalError(ctx, "who", error);
      return errorOutcome("internal", true);
    }
    if (allowed === true) {
      return undefined;
    }
    await report(ctx, "access.denied", "log");
    return errorOutcome("not_found", true);
  }

  async function runHandler(ctx: RequestContext<R, U>, user: U | null, input: RouteInput): Promise<Outcome> {
    try {
      return toOutcome(await ctx.request.route.handler({ user, input }));
    } catch (error) {
      logInternalError(ctx, "handler", error);
      return errorOutcome("internal", true);
    }
  }

  async function report(
    ctx: RequestContext<R, U>,
    signal: ScoredSignal,
    action: "log" | "block",
    details?: InputFailure,
  ): Promise<void> {
    const actorHash = scoreActor(ctx);
    const scored = await ctx.store.addScore(actorHash, POINTS[signal], HALF_LIFE_MS, scoreTtlMs);
    emit({
      type: "incident",
      id: randomId(),
      at: timestamp(),
      route: ctx.request.route.routeId,
      actorHash,
      signal,
      score: scored.ok ? readScore(scored.value) : 0,
      action,
      mode,
      ...(details === undefined
        ? {}
        : { issues: details.issues, issueCount: details.issueCount, unknownKeys: details.unknownKeys }),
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
  // request itself may be what threw.
  function failSafe(request: PipelineRequest<R, U>, error: unknown, bodyRead: boolean): Outcome {
    try {
      emit({ type: "internal.error", at: timestamp(), route: request.route.routeId, stage: "pipeline", error });
    } catch {
      warnLogFailure();
    }
    return errorOutcome("internal", bodyRead);
  }

  // A log callback that throws or rejects must not turn a handled request into a crash. Any thenable
  // is caught, including a promise from another realm, which instanceof Promise would miss.
  function emit(event: LogEvent): void {
    try {
      const returned: unknown = log(event);
      if (isThenable(returned)) {
        Promise.resolve(returned).catch(warnLogFailure);
      }
    } catch {
      warnLogFailure();
    }
  }

  function warnLogFailure(): void {
    const at = performance.now();
    if (at - lastLogWarningAt < LOG_WARNING_INTERVAL_MS) {
      return;
    }
    lastLogWarningAt = at;
    // The error may quote the event, so only the fact is reported.
    process.emitWarning("egide: log threw", { code: "EGIDE_LOG_FAILED" });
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
    return errorOutcome("not_found", true);
  }
  return branded.body === undefined
    ? emptyOutcome(branded.status, branded.headers)
    : jsonOutcome(branded.status, branded.body, branded.headers);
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

// Store values may come from a third-party store written in JavaScript. Only a finite count is
// trusted; anything else fails open, like a store that is down. A numeric string is refused too, so
// "9" > 5 cannot block by coercion.
function readHit(result: StoreResult<unknown>): { count: number; resetMs: number } | undefined {
  if (!result.ok || typeof result.value !== "object" || result.value === null) {
    return undefined;
  }
  const { count, resetMs } = result.value as { count?: unknown; resetMs?: unknown };
  if (!isFiniteNumber(count)) {
    return undefined;
  }
  // rateLimitedOutcome turns a reset of 0 into Retry-After: 1.
  return { count, resetMs: isFiniteNumber(resetMs) ? resetMs : 0 };
}

// Rounded to two decimals: decay gives long fractions that carry no information in a log.
function readScore(value: unknown): number {
  return isFiniteNumber(value) ? Math.round(value * 100) / 100 : 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    ((typeof value === "object" && value !== null) || typeof value === "function") &&
    typeof (value as { then?: unknown }).then === "function"
  );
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
