import { METHODS } from "node:http";
import type { RouteMethod } from "@egide-js/core/adapter";
import { formatPath, isParam, parsePath, type PathSegments } from "./path.js";
import type { Layer } from "./router.js";

/** "GET /health": a route declared on the app itself with exactly this method and path. */
export interface AllowedRoute {
  readonly text: string;
  readonly method: string;
  readonly segments: PathSegments;
}

/** "/static/*": everything mounted on the app itself with use("/static", ...). */
export interface AllowedMount {
  readonly text: string;
  readonly prefix: string;
  readonly segments: PathSegments;
}

export interface AllowUnguarded {
  readonly routes: readonly AllowedRoute[];
  readonly mounts: readonly AllowedMount[];
}

export interface GuardedRoute {
  readonly routeId: string;
  readonly method: RouteMethod;
  readonly segments: PathSegments;
}

/** A segment that no application is expected to declare. */
const PROBE = "egide-probe";

export function parseAllowUnguarded(value: unknown): AllowUnguarded {
  if (value === undefined) {
    return { routes: [], mounts: [] };
  }
  if (!Array.isArray(value)) {
    throw new Error("egide: allowUnguarded must be an array of strings");
  }
  const routes: AllowedRoute[] = [];
  const mounts: AllowedMount[] = [];
  for (const entry of value as unknown[]) {
    if (typeof entry !== "string") {
      throw new Error("egide: allowUnguarded must be an array of strings");
    }
    if (entry.startsWith("/")) {
      mounts.push(parseMount(entry));
    } else {
      routes.push(parseRoute(entry));
    }
  }
  return { routes, mounts };
}

function parseRoute(text: string): AllowedRoute {
  const separator = text.indexOf(" ");
  const method = text.slice(0, separator);
  if (separator === -1 || !METHODS.includes(method)) {
    throw invalidEntry(text);
  }
  return { text, method, segments: parsePath(text.slice(separator + 1), "allowUnguarded path") };
}

function parseMount(text: string): AllowedMount {
  if (!text.endsWith("/*")) {
    throw invalidEntry(text);
  }
  const prefix = text.slice(0, -"/*".length);
  if (prefix === "" || prefix === "/") {
    throw new Error(`egide: allowUnguarded entry "${text}" would allow the whole app`);
  }
  const segments = parsePath(prefix, "allowUnguarded prefix");
  if (segments.some(isParam)) {
    throw new Error(`egide: allowUnguarded entry "${text}": a prefix cannot hold parameters`);
  }
  return { text, prefix: formatPath(segments), segments };
}

function invalidEntry(text: string): Error {
  return new Error(`egide: allowUnguarded entry "${text}" must look like "GET /health" or "/static/*"`);
}

/**
 * Everything on the app runs before the guards. An entry may carve a fixed path out of a guarded
 * parameter, as "GET /accounts/me" does with "/accounts/:id", but not hide a whole guarded route or
 * cut across it.
 */
export function findConflicts({ routes, mounts }: AllowUnguarded, guarded: readonly GuardedRoute[]): string[] {
  return guarded.flatMap((route) => [
    ...routes.filter((entry) => routeHides(entry, route)).map(({ text }) => `"${text}" covers ${route.routeId}`),
    ...mounts.filter((entry) => mountHides(entry, route)).map(({ text }) => `"${text}" covers ${route.routeId}`),
  ]);
}

function routeHides(entry: AllowedRoute, route: GuardedRoute): boolean {
  // Express serves HEAD with the GET route.
  const sameMethod = entry.method === route.method || (entry.method === "HEAD" && route.method === "GET");
  return (
    sameMethod &&
    entry.segments.length === route.segments.length &&
    overlaps(entry.segments, route.segments) &&
    !isCarvedOut(entry.segments, route.segments)
  );
}

function mountHides({ segments }: AllowedMount, route: GuardedRoute): boolean {
  const covered = route.segments.slice(0, segments.length);
  return covered.length === segments.length && overlaps(segments, covered) && !isCarvedOut(segments, covered);
}

/** For two paths of the same length: true when one URL can match both. */
function overlaps(left: PathSegments, right: PathSegments): boolean {
  return left.every((segment, index) => {
    const other = right[index] ?? "";
    return isParam(segment) || isParam(other) || segment.toLowerCase() === other.toLowerCase();
  });
}

/** For overlapping paths: true when `path` matches some, but not all, of the URLs of `route`, and no other. */
function isCarvedOut(path: PathSegments, route: PathSegments): boolean {
  const fixesParam = (segment: string, index: number): boolean => !isParam(segment) && isParam(route[index] ?? "");
  const widens = (segment: string, index: number): boolean => isParam(segment) && !isParam(route[index] ?? "");
  return path.some(fixesParam) && !path.some(widens);
}

/** A URL of the guarded route, to find what can run in front of it. */
export function sampleUrl({ segments }: GuardedRoute): PathSegments {
  return segments.map((segment) => (isParam(segment) ? PROBE : segment));
}

/** True when the layer was mounted with use() at exactly this prefix. Needs router 2.3. */
export function isMountedAt({ rawPath }: Layer, { prefix }: AllowedMount): boolean {
  return typeof rawPath === "string" && rawPath.replace(/\/+$/, "") === prefix;
}
