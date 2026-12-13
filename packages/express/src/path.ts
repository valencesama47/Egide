/** A route path or prefix, split into segments such as "accounts" and ":id". The root path has none. */
export type PathSegments = readonly string[];

// The router compares static segments with the raw, percent-encoded URL, so a character that clients
// encode would give a route that never matches.
const STATIC_SEGMENT = /^[A-Za-z0-9._~$&',;=@-]+$/;
const PARAM_SEGMENT = /^:[A-Za-z_$][\w$]*$/;

/**
 * Accepts static segments and ":name" segments only. The rest of the Express 5 path syntax is
 * refused, because the parameter names must be known when the route is declared. A trailing slash is
 * dropped: Express ignores it when matching. `label` starts the error message.
 */
export function parsePath(path: unknown, label: string): PathSegments {
  if (typeof path !== "string" || !path.startsWith("/")) {
    throw new Error(`egide: ${label} must be a string starting with "/"`);
  }
  if (path === "/") {
    return [];
  }
  const segments = path.slice(1).replace(/\/$/, "").split("/");
  const invalid = segments.find((segment) => !isSupported(segment));
  if (invalid !== undefined) {
    throw new Error(`egide: ${label} "${path}": segment "${invalid}" is not supported, use plain ASCII text or ":name"`);
  }
  return segments;
}

export function formatPath(segments: PathSegments): string {
  return `/${segments.join("/")}`;
}

export function paramNames(segments: PathSegments): string[] {
  return segments.filter(isParam).map((segment) => segment.slice(1));
}

/** Equal for two paths that match the same URLs: Express ignores case, and a parameter name plays no part. */
export function matchKey(segments: PathSegments): string {
  return formatPath(segments.map((segment) => (isParam(segment) ? ":" : segment.toLowerCase())));
}

// Clients resolve dot segments before they send the request. A parameter named __proto__ is lost when
// Express copies the parameters of the prefix into those of the path.
function isSupported(segment: string): boolean {
  return (PARAM_SEGMENT.test(segment) && segment !== ":__proto__") || (STATIC_SEGMENT.test(segment) && segment !== "." && segment !== "..");
}

export function isParam(segment: string): boolean {
  return segment.startsWith(":");
}
