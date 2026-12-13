import { METHODS } from "node:http";
import { isMountedAt, sampleUrl, type AllowUnguarded, type GuardedRoute } from "./allow-unguarded.js";
import { formatPath, type PathSegments } from "./path.js";
import {
  assertMountPaths,
  handlesRequests,
  isRouter,
  isSubApp,
  readAppRouter,
  readRouter,
  withOriginals,
  type Layer,
  type Route,
  type RouteHandler,
  type RouterView,
} from "./router.js";

export interface ScanRules {
  readonly allowed: AllowUnguarded;
  /** Functions passed to egide.unguarded(). */
  readonly marked: WeakSet<object>;
  readonly guarded: readonly GuardedRoute[];
  /** Layers added by install(). */
  readonly own: WeakSet<object>;
}

export interface ScanReport {
  readonly unguarded: readonly string[];
  readonly bodyParsers: readonly string[];
  /** Entries of allowUnguarded that match nothing. */
  readonly unused: readonly string[];
}

interface GuardedUrl {
  readonly method: string;
  readonly segments: PathSegments;
}

/** Where a router sits in the app. */
interface Place {
  /** Undefined when the router version does not expose it. */
  readonly path: string | undefined;
  /** True when no use() above the router has a path. */
  readonly atRoot: boolean;
  /** True below something marked or listed: only body parsers still matter there. */
  readonly vouched: boolean;
  /** The guarded URLs that go through the router, relative to it. */
  readonly guardedUrls: readonly GuardedUrl[];
  /** From the app router down, to stop at a router mounted inside itself. */
  readonly ancestors: readonly object[];
}

// Names are only used to refuse: a function can take any name.
const BODY_PARSERS: ReadonlySet<string> = new Set(["jsonParser", "urlencodedParser", "rawParser", "textParser"]);
const STATIC_FILES = "serveStatic";
/** In the place of a path that the router does not expose. */
export const UNKNOWN_PATH = "(unknown path)";

export function scanApp(app: object, rules: ScanRules): ScanReport {
  const { allowed, marked, guarded, own } = rules;
  const unguarded: string[] = [];
  const bodyParsers: string[] = [];
  const used = new Set<string>();

  function isMarked(handle: Layer["handle"]): boolean {
    return withOriginals(handle).some((fn) => marked.has(fn));
  }

  function walk(router: RouterView, place: Place): void {
    for (const [name, callbacks] of router.paramCallbacks) {
      // They run before the layer they belong to, guards included, and can answer the request.
      if (!place.vouched && !callbacks.every(isMarked)) {
        unguarded.push(`param "${name}"${nestedSuffix(place)}`);
      }
    }
    for (const layer of router.stack) {
      if (layer.route === undefined) {
        checkMount(layer, place);
      } else if (!own.has(layer)) {
        checkRoute(layer, layer.route, place);
      }
    }
  }

  function checkRoute(layer: Layer, route: Route, place: Place): void {
    const refused = new Set<string>();
    for (const handler of route.stack) {
      const listed = useRouteEntry(route, handler, place);
      const method = handler.method?.toUpperCase() ?? "ALL";
      if (BODY_PARSERS.has(handler.name) && place.guardedUrls.some((url) => servesUrl(layer, handler, url))) {
        bodyParsers.push(`${method} ${joinPath(place, route.path)} (${handler.name})`);
      } else if (!listed && !place.vouched && !isMarked(handler.handle) && handlesRequests(handler.handle)) {
        refused.add(method);
      }
    }
    for (const method of shortenMethods(refused)) {
      unguarded.push(`${method} ${joinPath(place, route.path)}${nestedSuffix(place)}`);
    }
  }

  function checkMount(layer: Layer, place: Place): void {
    const { handle, name } = layer;
    if (BODY_PARSERS.has(name) && place.guardedUrls.some((url) => throughMount(layer, url).length > 0)) {
      bodyParsers.push(`use ${joinPath(place, mountPath(layer))} (${name})`);
      return;
    }
    const vouched = useMountEntry(layer, place) || place.vouched || isMarked(handle);
    const router = withOriginals(handle).find(isRouter);
    if (router !== undefined) {
      checkRouter(layer, router, { ...place, vouched });
    }
    // Express calls the wrapper, which may answer without the router found in its __original. The
    // wrapper of OpenTelemetry has the properties of the router, so it counts as one.
    if (!isRouter(handle) && !vouched && !own.has(layer) && handlesRequests(handle) && !isPassThrough(layer, place)) {
      refuseMount(layer, isSubApp(layer) ? "sub-app" : name, place);
    }
  }

  function checkRouter(layer: Layer, router: Layer["handle"], place: Place): void {
    if (place.ancestors.includes(router)) {
      return;
    }
    const view = readRouter(router);
    if (view !== undefined) {
      walk(view, descend(layer, router, place));
    } else if (!place.vouched) {
      refuseMount(layer, "router of another Express version", place);
    }
  }

  function refuseMount(layer: Layer, kind: string, place: Place): void {
    unguarded.push(`use ${joinPath(place, mountPath(layer))} (${kind})${nestedSuffix(place)}`);
  }

  function useRouteEntry({ path }: Route, { method }: RouteHandler, place: Place): boolean {
    if (!isAppLevel(place) || typeof path !== "string" || method === undefined) {
      return false;
    }
    const text = `${method.toUpperCase()} ${path}`;
    const listed = allowed.routes.some((entry) => entry.text === text);
    if (listed) {
      used.add(text);
    }
    return listed;
  }

  function useMountEntry(layer: Layer, place: Place): boolean {
    const entry = isAppLevel(place) ? allowed.mounts.find((mount) => isMountedAt(layer, mount)) : undefined;
    if (entry !== undefined) {
      used.add(entry.text);
    }
    return entry !== undefined;
  }

  const appRouter = readAppRouter(app);
  const [firstMount] = allowed.mounts;
  if (firstMount !== undefined) {
    assertMountPaths(appRouter, firstMount.text);
  }
  walk(appRouter, { path: "", atRoot: true, vouched: false, guardedUrls: guardedUrlsOf(guarded), ancestors: [] });
  const unused = [...allowed.routes, ...allowed.mounts].map(({ text }) => text).filter((text) => !used.has(text));
  return { unguarded, bodyParsers: [...new Set(bodyParsers)], unused };
}

/**
 * Without a path, a middleware that answers looks like one that passes the request on, such as
 * cors(). What is known to answer is refused, the rest is trusted.
 */
function isPassThrough(layer: Layer, { atRoot }: Place): boolean {
  return atRoot && layer.slash && !isSubApp(layer) && layer.name !== STATIC_FILES;
}

function guardedUrlsOf(guarded: readonly GuardedRoute[]): GuardedUrl[] {
  const urls = guarded.map((route) => ({ method: route.method.toLowerCase(), segments: sampleUrl(route) }));
  return [...new Map(urls.map((url) => [`${url.method} ${formatPath(url.segments)}`, url])).values()];
}

/** The part of the URL left after the mount path, in a list, or an empty list when the layer is not on its way. */
function throughMount(layer: Layer, { method, segments }: GuardedUrl): GuardedUrl[] {
  for (let length = 0; length <= segments.length; length += 1) {
    if (layer.match(formatPath(segments.slice(0, length)))) {
      return [{ method, segments: segments.slice(length) }];
    }
  }
  return [];
}

function servesUrl(layer: Layer, handler: RouteHandler, { method, segments }: GuardedUrl): boolean {
  return (handler.method === undefined || handler.method === method) && Boolean(layer.match(formatPath(segments)));
}

function descend(layer: Layer, router: Layer["handle"], place: Place): Place {
  const path = mountPath(layer);
  return {
    path: place.path === undefined || path === undefined ? undefined : `${place.path}${path === "/" ? "" : printPath(path)}`,
    atRoot: place.atRoot && layer.slash,
    vouched: place.vouched,
    guardedUrls: place.guardedUrls.flatMap((url) => throughMount(layer, url)),
    ancestors: [...place.ancestors, router],
  };
}

function isAppLevel({ ancestors }: Place): boolean {
  return ancestors.length === 0;
}

function mountPath({ slash, rawPath }: Layer): unknown {
  return slash ? "/" : rawPath;
}

function joinPath(place: Place, path: unknown): string {
  if (path === undefined) {
    return UNKNOWN_PATH;
  }
  const parent = place.path ?? UNKNOWN_PATH;
  return path === "/" && parent !== "" ? parent : `${parent}${printPath(path)}`;
}

function printPath(path: unknown): string {
  return Array.isArray(path) ? `[${path.map(String).join(", ")}]` : String(path);
}

// Otherwise the route is taken for one declared on the app, which allowUnguarded could list.
function nestedSuffix(place: Place): string {
  return isAppLevel(place) ? "" : " in a nested router";
}

function shortenMethods(methods: ReadonlySet<string>): readonly string[] {
  // app.all() adds one handler per method.
  return methods.has("ALL") || methods.size === METHODS.length ? ["ALL"] : [...methods];
}
