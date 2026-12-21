import type { Actor, GuardMethod } from "@egide-js/core";
import {
  createPipeline,
  createSafeLog,
  createStoreGuard,
  defineRoute,
  errorOutcome,
  notFoundOutcome,
  resolveCoreOptions,
  type CompiledRoute,
  type CoreOptions,
  type LogWriter,
  type PipelineRequest,
  type ResolvedCoreOptions,
  type RouteMethod,
} from "@egide-js/core/adapter";
import express, {
  type Application,
  type ErrorRequestHandler,
  type Request,
  type RequestHandler,
  type Response,
  type Router,
} from "express";
import { parseAllowUnguarded, type GuardedRoute } from "./allow-unguarded.js";
import { createBodyReader } from "./body.js";
import { formatPath, matchKey, paramNames, parsePath, type PathSegments } from "./path.js";
import { sendFailure, sendOutcome } from "./respond.js";
import { interceptRequests, isApplication, readAppRouter, readOwnRouter } from "./router.js";
import type { ScanRules } from "./scan.js";
import { assertAppIsGuarded, createFirstRequestCheck } from "./startup-check.js";

export interface EgideOptions<U extends Actor> extends CoreOptions {
  /** Returns the caller, or null when anonymous. Runs before the body is read, so req.body is undefined. */
  identify: (req: Request) => U | null | Promise<U | null>;
  /**
   * What install() accepts outside of guards, when declared on the app itself: "GET /health" for a
   * route with exactly this method and path, "/static/*" for everything mounted at "/static". An
   * entry that matches nothing is refused.
   */
  allowUnguarded?: readonly string[];
}

export interface GuardOptions<Prefix extends string = string> {
  /** Mount path of the routes, "/" by default. May hold parameters, such as "/tenants/:tenantId". */
  prefix?: Prefix;
}

/**
 * Paths hold static segments and ":name" segments only. As in Express, case and a trailing slash do
 * not matter, and the first declared route wins: declare "/me" before "/:id".
 */
export interface Guard<U extends Actor, Prefix extends string = string> {
  readonly get: GuardMethod<U, Prefix>;
  readonly post: GuardMethod<U, Prefix>;
  readonly put: GuardMethod<U, Prefix>;
  readonly patch: GuardMethod<U, Prefix>;
  readonly delete: GuardMethod<U, Prefix>;
}

/**
 * The overloads give the parameters of an inline handler their types, and accept a handler typed for
 * its own path.
 */
export interface Unguarded {
  <T extends RequestHandler>(handler: T): T;
  <T extends ErrorRequestHandler>(handler: T): T;
  <T extends (...args: never[]) => unknown>(handler: T): T;
}

export interface Egide<U extends Actor> {
  /** Types the parameters of a literal prefix too. A `Guard<U>` annotation keeps only those of each path. */
  readonly guard: <Prefix extends string = "/">(options?: GuardOptions<Prefix>) => Guard<U, Prefix>;
  /**
   * Allows this very function outside of guards, wherever it is mounted, and returns it. A router is
   * allowed with everything in it. A sub-app cannot be marked: list its path in allowUnguarded.
   */
  readonly unguarded: Unguarded;
  /**
   * Mounts every guard on the app, then the 404 and error handlers. Call it once, after all routes
   * and middleware and before listen(): a route added later blocks every request with a 500.
   * Throws, with the app unchanged, when a route of the app is neither guarded nor allowed.
   */
  readonly install: (app: Application) => void;
}

const ADAPTER_OPTIONS: readonly (keyof EgideOptions<Actor>)[] = ["identify", "allowUnguarded"];

// The 404 handler of the first instance would hide every route of a second one.
const installedApps = new WeakSet<Application>();

interface Mount {
  readonly prefix: string;
  readonly router: Router;
}

/** Validates the options and throws on the first invalid one. */
export function createEgide<U extends Actor>(options: EgideOptions<U>): Egide<U> {
  const resolved = resolveCoreOptions(options, ADAPTER_OPTIONS);
  // Wrapped once for the adapter and the pipeline, so a failing callback gives one warning a minute in all.
  const core = { ...resolved, log: createSafeLog(resolved.log) };
  const toHandler = createRouteHandlers(options, core);
  const declaredRoutes = new Map<string, string>();
  const mounts: Mount[] = [];
  const guarded: GuardedRoute[] = [];
  const marked = new WeakSet<object>();
  const rules: ScanRules = {
    allowed: parseAllowUnguarded(options.allowUnguarded),
    marked,
    guarded,
    own: new WeakSet<object>(),
  };
  let installed = false;

  function assertNotInstalled(action: string): void {
    if (installed) {
      throw new Error(`egide: ${action} after install()`);
    }
  }

  function guard<Prefix extends string = "/">(guardOptions: GuardOptions<Prefix> = {}): Guard<U, Prefix> {
    assertNotInstalled("guard() called");
    const prefix = parsePrefix(guardOptions);
    const router = express.Router({ mergeParams: true });
    // First in the router: otherwise Express answers OPTIONS itself, with the methods of each path.
    router.use(refuseOptions);
    mounts.push({ prefix: formatPath(prefix), router });

    const method =
      (name: RouteMethod): GuardMethod<U, Prefix> =>
      (path, rules, handler) => {
        assertNotInstalled("route declared");
        const own = parsePath(path, `${name} path`);
        const full = [...prefix, ...own];
        const route = defineRoute<U>({
          method: name,
          pattern: formatPath(full),
          paramNames: paramNames(full),
          rules,
          handler,
        });
        claimRoute(declaredRoutes, route.routeId, `${name} ${matchKey(full)}`);
        guarded.push({ routeId: route.routeId, method: name, segments: full });
        router[toRouterMethod(name)](formatPath(own), toHandler(route));
      };

    return {
      get: method("GET"),
      post: method("POST"),
      put: method("PUT"),
      patch: method("PATCH"),
      delete: method("DELETE"),
    };
  }

  function unguarded<T extends (...args: never[]) => unknown>(handler: T): T {
    assertNotInstalled("unguarded() called");
    if (Array.isArray(handler)) {
      throw new Error("egide: unguarded() takes one function, mark each function of the list");
    }
    if (typeof (handler as unknown) !== "function") {
      throw new Error("egide: unguarded() expects a function");
    }
    if (isApplication(handler)) {
      // Express mounts a sub-app behind a function of its own, so the mark would not be seen.
      throw new Error('egide: unguarded() cannot mark a sub-app, list its path in allowUnguarded, such as "/admin/*"');
    }
    marked.add(handler);
    return handler;
  }

  function install(app: Application): void {
    if (installed) {
      throw new Error("egide: install() called twice");
    }
    assertApplication(app);
    if (installedApps.has(app)) {
      throw new Error("egide: another instance is already installed on this app");
    }
    assertAppIsGuarded(app, rules);
    const routes = mounts.flatMap(({ router }) => readOwnRouter(router).stack);
    interceptRequests(app, createFirstRequestCheck(app, rules, core.log));
    installedApps.add(app);
    installed = true;
    const before = readAppRouter(app).stack.length;
    for (const { prefix, router } of mounts) {
      app.use(prefix, router);
    }
    app.use(sendNotFound);
    app.use(createErrorHandler(core.log));
    // By layer, not by function: some monitoring tools replace the functions when they are mounted.
    const added = readAppRouter(app).stack.slice(before);
    for (const layer of [...added, ...routes]) {
      rules.own.add(layer);
    }
  }

  return { guard, unguarded, install };
}

function createRouteHandlers<U extends Actor>(
  { identify }: EgideOptions<U>,
  core: ResolvedCoreOptions,
): (route: CompiledRoute<U>) => RequestHandler {
  const { log } = core;
  const storeGuard = createStoreGuard(core.store, {
    timeoutMs: core.storeTimeoutMs,
    onUnavailable: () => {
      log({ type: "store.unavailable", at: timestamp() });
    },
  });
  const pipeline = createPipeline<Request, U>({ options: core, identify, storeGuard });
  const readBody = createBodyReader(core.bodyLimit);
  const warnMissingAddress = createAddressWarning();

  function adapt(route: CompiledRoute<U>, req: Request, res: Response): PipelineRequest<Request, U> {
    return {
      native: req,
      route,
      remoteAddress: req.socket.remoteAddress,
      forwardedFor: req.headers["x-forwarded-for"],
      params: req.params,
      query: req.query,
      readBody: () => readBody(req, res),
    };
  }

  return (route) => async (req, res) => {
    warnMissingAddress(req);
    if ((req.body as unknown) !== undefined) {
      // The parser ran before the 401 and the rate limits, and without bodyLimit.
      log({ type: "egide.body_already_parsed", at: timestamp(), route: route.routeId });
      sendOutcome(req, res, errorOutcome("internal"));
      return;
    }
    sendOutcome(req, res, await pipeline.run(adapt(route, req, res)));
  };
}

// A closed socket has no address either, so it is not taken for a Unix socket.
function createAddressWarning(): (req: Request) => void {
  let warned = false;
  return ({ socket }) => {
    if (warned || socket.remoteAddress !== undefined || socket.destroyed) {
      return;
    }
    warned = true;
    process.emitWarning("egide: requests have no IP address (Unix socket), so all clients share one IP rate limit", {
      code: "EGIDE_NO_CLIENT_ADDRESS",
    });
  };
}

const sendNotFound: RequestHandler = (req, res) => {
  sendOutcome(req, res, notFoundOutcome());
};

const refuseOptions: RequestHandler = (req, res, next) => {
  if (req.method === "OPTIONS") {
    sendNotFound(req, res, next);
  } else {
    next();
  }
};

// Never calls next(error): the final handler of Express prints the error with its stack to stderr, and
// what it writes can throw outside of the request.
function createErrorHandler(log: LogWriter): ErrorRequestHandler {
  function fail(error: unknown, req: Request, res: Response): void {
    log({ type: "app.error", at: timestamp(), error });
    try {
      sendFailure(req, res);
    } catch (sendError) {
      log({ type: "app.error", at: timestamp(), error: sendError });
      req.socket.destroy();
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Express tells error handlers by their four parameters.
  return (error: unknown, req, res, _next) => {
    if (!isMalformedParam(error)) {
      fail(error, req, res);
      return;
    }
    try {
      // Only raised when the path has the shape of an existing route, so a 400 would reveal it.
      sendOutcome(req, res, notFoundOutcome());
    } catch (sendError) {
      fail(sendError, req, res);
    }
  };
}

// The router sets the status on the URIError of its own decoding, such as for GET /accounts/%E0. A
// URIError thrown by application code has none.
function isMalformedParam(error: unknown): boolean {
  return error instanceof URIError && (error as URIError & { status?: unknown }).status === 400;
}

function claimRoute(declaredRoutes: Map<string, string>, routeId: string, key: string): void {
  const existing = declaredRoutes.get(key);
  if (existing === routeId) {
    throw new Error(`egide: ${routeId} is declared twice`);
  }
  if (existing !== undefined) {
    throw new Error(`egide: ${routeId} matches the same requests as ${existing}`);
  }
  declaredRoutes.set(key, routeId);
}

function parsePrefix(options: unknown): PathSegments {
  if (typeof options !== "object" || options === null) {
    throw new Error("egide: guard options must be an object");
  }
  const unknownKey = Object.keys(options).find((key) => key !== "prefix");
  if (unknownKey !== undefined) {
    throw new Error(`egide: unknown guard option "${unknownKey}", expected prefix`);
  }
  const { prefix = "/" } = options as { prefix?: unknown };
  return parsePath(prefix, "guard prefix");
}

// A Router has use() but not set(). It is refused because the 404 and error handlers must close the app.
function assertApplication(app: unknown): void {
  const candidate = app as { use?: unknown; set?: unknown } | null | undefined;
  if (typeof candidate?.use !== "function" || typeof candidate.set !== "function") {
    throw new Error("egide: install() expects an Express application");
  }
}

function toRouterMethod(method: RouteMethod): "get" | "post" | "put" | "patch" | "delete" {
  return method.toLowerCase() as "get" | "post" | "put" | "patch" | "delete";
}

function timestamp(): string {
  return new Date().toISOString();
}
