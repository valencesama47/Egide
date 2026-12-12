// Symbol.for so that replies built by another copy of core in the same process are still recognized.
const REPLY_BRAND: unique symbol = Symbol.for("egide.reply");

export type ReplyHeaders = Readonly<Record<string, string | readonly string[]>>;

export interface ReplyInit<B> {
  status: number;
  headers?: ReplyHeaders;
  body?: B;
}

export interface Reply<B = unknown> {
  readonly [REPLY_BRAND]: true;
  readonly kind: "reply";
  readonly status: number;
  readonly headers: ReplyHeaders;
  readonly body: B | undefined;
}

export interface NotFound {
  readonly [REPLY_BRAND]: true;
  readonly kind: "notFound";
}

// The adapter and Node own the body framing and the connection. A Trailer header without chunked encoding
// even makes Node throw while the response is written.
const FORBIDDEN_HEADERS = new Set([
  "connection",
  "content-length",
  "content-type",
  "keep-alive",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

const HEADER_NAME_PATTERN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

// Same rule as Node's http module, checked here so a bad value fails in reply() and not halfway through sending.
const HEADER_VALUE_PATTERN = /^[\t\x20-\x7e\x80-\xff]*$/;

const STATUSES_WITHOUT_BODY = new Set([204, 205, 304]);

const NOT_FOUND: NotFound = Object.freeze({ [REPLY_BRAND]: true as const, kind: "notFound" as const });

/** Handler result with an explicit status and headers. Return it from the handler, never throw it. */
export function reply<B = undefined>(init: ReplyInit<B>): Reply<B> {
  // A default, not ??, so that a null from JavaScript callers is refused instead of read as no headers.
  const { status, headers = {}, body } = init;
  return buildReply(status, headers, body);
}

/** The canonical 404, identical to the response for an unknown route. Return it from the handler, never throw it. */
export function notFound(): NotFound {
  return NOT_FOUND;
}

/**
 * For adapters. Returns undefined when the handler result carries no reply brand, and otherwise a
 * validated, frozen copy. Throws when the brand is present but the shape is invalid: the brand is
 * global, so any object can carry it, and the adapter must answer 500 rather than send it as is.
 * A branded "reply" must carry a headers object, even empty: every copy of core sets `headers: {}`.
 */
export function readReply(value: unknown): Reply | NotFound | undefined {
  if ((typeof value !== "object" && typeof value !== "function") || value === null) {
    return undefined;
  }
  const candidate = value as Partial<Record<typeof REPLY_BRAND | keyof Reply, unknown>>;
  const brand = candidate[REPLY_BRAND];
  if (brand === undefined) {
    return undefined;
  }
  const kind = candidate.kind;
  if (brand === true && kind === "notFound") {
    return NOT_FOUND;
  }
  if (brand !== true || kind !== "reply") {
    throw new Error("egide: handler returned an invalid reply");
  }
  return buildReply(candidate.status, candidate.headers, candidate.body);
}

function buildReply<B>(status: unknown, headers: unknown, body: B | undefined): Reply<B> {
  if (typeof status !== "number" || !Number.isInteger(status) || status < 200 || status > 599) {
    throw new Error("egide: reply status must be an integer from 200 to 599");
  }
  if (body !== undefined && STATUSES_WITHOUT_BODY.has(status)) {
    throw new Error(`egide: reply status ${String(status)} cannot have a body`);
  }
  return Object.freeze({
    [REPLY_BRAND]: true as const,
    kind: "reply" as const,
    status,
    headers: copyHeaders(headers),
    body,
  });
}

// Copied and frozen so a handler cannot add a refused header after validation. The null prototype
// keeps an own "__proto__" key (from JSON.parse) a plain entry, validated like any other header.
function copyHeaders(headers: unknown): ReplyHeaders {
  if (!isPlainObject(headers)) {
    throw new Error("egide: reply headers must be a plain object");
  }
  const copy = Object.create(null) as Record<string, string | readonly string[]>;
  const seen = new Set<string>();
  for (const [name, value] of Object.entries(headers)) {
    const lowerName = name.toLowerCase();
    if (!HEADER_NAME_PATTERN.test(name)) {
      throw new Error("egide: reply header name is not a valid HTTP token");
    }
    if (FORBIDDEN_HEADERS.has(lowerName)) {
      throw new Error(`egide: reply cannot set the ${lowerName} header`);
    }
    if (seen.has(lowerName)) {
      throw new Error(`egide: reply header ${lowerName} is set twice`);
    }
    seen.add(lowerName);
    copy[name] = copyHeaderValue(value, lowerName);
  }
  return Object.freeze(copy);
}

function copyHeaderValue(value: unknown, name: string): string | readonly string[] {
  if (isHeaderString(value, name)) {
    return value;
  }
  if (Array.isArray(value)) {
    // Copied before validation: a Proxy array could return other items on a second read.
    const items: unknown[] = [...(value as unknown[])];
    if (items.every((item): item is string => isHeaderString(item, name))) {
      return Object.freeze(items);
    }
  }
  throw new Error(`egide: reply header ${name} must be a string or an array of strings`);
}

function isHeaderString(value: unknown, name: string): value is string {
  if (typeof value !== "string") {
    return false;
  }
  if (!HEADER_VALUE_PATTERN.test(value)) {
    throw new Error(`egide: reply header ${name} has an invalid character`);
  }
  return true;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
