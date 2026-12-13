// The only file that reads the private structures of express and router. test/router-internals.test.ts
// pins each of them, and whatever does not have the expected shape is refused.
import { createRequire } from "node:module";
import type { Request, Response } from "express";

type AnyFunction = (...args: never[]) => unknown;

export interface RouteHandler {
  readonly name: string;
  readonly handle: AnyFunction;
  /** Lowercase. Undefined for a handler added with all() on a router or a route. */
  readonly method: string | undefined;
}

export interface Route {
  /** As given to Express: a string, an array or a RegExp. */
  readonly path: unknown;
  readonly stack: readonly RouteHandler[];
}

export interface Layer {
  readonly name: string;
  readonly handle: AnyFunction;
  readonly route: Route | undefined;
  /** True only for use() without a path, or with exactly "/". */
  readonly slash: boolean;
  /** The path given to use() or to the route, from router 2.3 on. */
  readonly rawPath?: unknown;
  readonly match: (path: string) => unknown;
}

export interface RouterView {
  readonly stack: readonly Layer[];
  readonly paramCallbacks: ReadonlyMap<string, readonly AnyFunction[]>;
}

type AppHandle = (this: unknown, req: Request, res: Response, next?: unknown) => void;

const MAX_WRAPPERS = 10;

/** Throws when the router does not have the expected shape. */
export function readAppRouter(app: object): RouterView {
  return readOwnRouter((app as { router?: unknown }).router);
}

/** For a router made by the Express of this package. Throws when it does not have the expected shape. */
export function readOwnRouter(router: unknown): RouterView {
  const view = readRouter(router);
  if (view === undefined) {
    throw new Error(`egide: cannot read the router of the app, this version of Express is not supported (${detectVersions()})`);
  }
  return view;
}

/** Undefined when the router does not have the expected shape, such as one made by Express 4. */
export function readRouter(router: unknown): RouterView | undefined {
  const { stack, params } = fieldsOf(router);
  return Array.isArray(stack) && stack.every(isLayer) && isParams(params)
    ? { stack, paramCallbacks: new Map(Object.entries(params)) }
    : undefined;
}

/** Entries such as "/static/*" are compared with the path given to use(), which older routers do not keep. */
export function assertMountPaths({ stack }: RouterView, entry: string): void {
  if (stack.some(({ rawPath }) => rawPath === undefined)) {
    throw new Error(
      `egide: allowUnguarded entry "${entry}" needs router 2.3 or later (${detectVersions()}), update the router package that express depends on`,
    );
  }
}

/**
 * The function and the ones it wraps. OpenTelemetry replaces layer.handle inside use() and, as all
 * users of shimmer do, keeps the replaced function in __original. Without it, a marked middleware
 * would be refused as soon as the app is monitored.
 */
export function withOriginals(handle: AnyFunction): readonly AnyFunction[] {
  const chain = [handle];
  let { __original: next } = fieldsOf(handle);
  while (typeof next === "function" && chain.length <= MAX_WRAPPERS) {
    chain.push(next as AnyFunction);
    next = fieldsOf(next).__original;
  }
  return chain;
}

/** True for a Router, and not for another framework that also keeps a stack, such as connect. */
export function isRouter(handle: AnyFunction): boolean {
  const { stack, param, route } = fieldsOf(handle);
  return Array.isArray(stack) && typeof param === "function" && typeof route === "function";
}

/** app.use(subApp) hides the sub-app in a closure named mounted_app, router.use(subApp) does not. */
export function isSubApp({ name, handle }: Pick<Layer, "name" | "handle">): boolean {
  return (
    name === "mounted_app" ||
    withOriginals(handle).some((fn) => isApplication(fn) || (Array.isArray(fieldsOf(fn).stack) && !isRouter(fn)))
  );
}

export function isApplication(value: unknown): boolean {
  const { handle, set } = fieldsOf(value);
  return typeof handle === "function" && typeof set === "function";
}

/** The router never calls a handler of four or more parameters for a request without error. */
export function handlesRequests(handle: AnyFunction): boolean {
  return handle.length <= 3;
}

/**
 * Runs `admit` before anything mounted on the app, even a layer moved to the front of the stack later.
 * Express reads app.handle on each request, both for a server and for a parent app.
 */
export function interceptRequests(app: object, admit: (req: Request, res: Response) => boolean): void {
  const target = app as { handle?: unknown };
  const { handle } = target;
  if (typeof handle !== "function") {
    throw new Error(`egide: the app has no handle(), this version of Express is not supported (${detectVersions()})`);
  }
  const original = handle as AppHandle;
  const intercepted: AppHandle = function (req, res, next) {
    if (admit(req, res)) {
      original.call(this, req, res, next);
    }
  };
  target.handle = intercepted;
}

function isLayer(value: unknown): value is Layer {
  const { name, handle, slash, match, route } = fieldsOf(value);
  return (
    typeof name === "string" &&
    typeof handle === "function" &&
    typeof slash === "boolean" &&
    typeof match === "function" &&
    "route" in (value as object) &&
    (route === undefined || isRoute(route))
  );
}

function isRoute(value: unknown): value is Route {
  const { path, stack } = fieldsOf(value);
  return path !== undefined && Array.isArray(stack) && stack.every(isRouteHandler);
}

function isRouteHandler(value: unknown): value is RouteHandler {
  const { name, handle, method } = fieldsOf(value);
  return (
    typeof name === "string" &&
    typeof handle === "function" &&
    "method" in (value as object) &&
    (method === undefined || typeof method === "string")
  );
}

function isParams(value: unknown): value is Record<string, AnyFunction[]> {
  const isList = (callbacks: unknown): boolean =>
    Array.isArray(callbacks) && callbacks.every((callback) => typeof callback === "function");
  return typeof value === "object" && value !== null && Object.values(value).every(isList);
}

function fieldsOf(value: unknown): Record<string, unknown> {
  return (typeof value === "object" && value !== null) || typeof value === "function"
    ? (value as Record<string, unknown>)
    : {};
}

function detectVersions(): string {
  return `express ${detectVersion("express")}, router ${detectVersion("router")}`;
}

function detectVersion(name: "express" | "router"): string {
  try {
    const fromHere = createRequire(import.meta.url);
    // router is a dependency of express, not of this package.
    const load = name === "express" ? fromHere : createRequire(fromHere.resolve("express"));
    return (load(`${name}/package.json`) as { version: string }).version;
  } catch {
    // A bundled app has no package.json to read, and the caller is already reporting an error.
    return "unknown";
  }
}
