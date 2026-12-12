export type OutcomeHeaders = Readonly<Record<string, string | readonly string[]>>;

/** What the adapter sends. Core sets no header beyond Content-Type, Content-Length and Retry-After. */
export interface Outcome {
  readonly status: number;
  readonly headers: OutcomeHeaders;
  readonly body: Buffer | undefined;
  /**
   * True when the adapter must send `Connection: close`: a response decided before the body was read
   * (401, 403, 429 or an early 500), so Node does not keep reading a body nobody wants. Always false
   * on a 404, which must stay identical to the 404 of an unknown route (R01).
   */
  readonly closeConnection: boolean;
}

export type ErrorCode = "invalid_input" | "unauthenticated" | "forbidden" | "not_found" | "rate_limited" | "internal";

interface SerializedError {
  readonly status: number;
  readonly body: Buffer;
  readonly headers: OutcomeHeaders;
}

const JSON_CONTENT_TYPE = "application/json; charset=utf-8";

const EMPTY_HEADERS: OutcomeHeaders = Object.freeze({});

// Serialized once: every 404 then carries the same bytes, whether it comes from who or an unknown route.
const ERRORS: Readonly<Record<ErrorCode, SerializedError>> = Object.freeze({
  invalid_input: serializeError(400, "invalid_input"),
  unauthenticated: serializeError(401, "unauthenticated"),
  forbidden: serializeError(403, "forbidden"),
  not_found: serializeError(404, "not_found"),
  rate_limited: serializeError(429, "rate_limited"),
  internal: serializeError(500, "internal"),
});

/**
 * The canonical 404. The adapter answers unknown routes with it, so a denial from `who` cannot be
 * told apart from a route that does not exist.
 */
export function notFoundOutcome(): Outcome {
  return errorOutcome("not_found", false);
}

export function errorOutcome(code: Exclude<ErrorCode, "rate_limited">, bodyWasRead: boolean): Outcome {
  const { status, body, headers } = ERRORS[code];
  return freezeOutcome(status, headers, copy(body), !bodyWasRead && code !== "not_found");
}

/**
 * Retry-After is in whole seconds, rounded up and at least 1, so a client never retries inside the
 * window. Limits run before the body is read, so the connection is always closed.
 */
export function rateLimitedOutcome(resetMs: number): Outcome {
  const { status, body, headers } = ERRORS.rate_limited;
  const seconds = Number.isFinite(resetMs) ? Math.max(1, Math.ceil(resetMs / 1000)) : 1;
  return freezeOutcome(status, Object.freeze({ ...headers, "Retry-After": String(seconds) }), copy(body), true);
}

/**
 * For handler results, which only exist once the body was read. Throws when the value cannot be
 * serialized (BigInt, cycle, throwing toJSON) or serializes to nothing (a function or a symbol), so
 * the pipeline answers 500 instead of an empty 200.
 */
export function jsonOutcome(status: number, value: unknown, headers: OutcomeHeaders = EMPTY_HEADERS): Outcome {
  const json: unknown = JSON.stringify(value);
  if (typeof json !== "string") {
    throw new TypeError("egide: handler result is not serializable to JSON");
  }
  const body = Buffer.from(json, "utf8");
  return freezeOutcome(status, Object.freeze({ ...headers, ...jsonHeaders(body) }), body, false);
}

/** For handler results without a body. */
export function emptyOutcome(status: number, headers: OutcomeHeaders = EMPTY_HEADERS): Outcome {
  return freezeOutcome(status, headers, undefined, false);
}

function serializeError(status: number, code: ErrorCode): SerializedError {
  const body = Buffer.from(JSON.stringify({ error: code }), "utf8");
  return Object.freeze({ status, body, headers: jsonHeaders(body) });
}

// A Buffer cannot be frozen, so each error outcome gets its own copy and an adapter that writes into
// one cannot change the next response.
function copy(body: Buffer): Buffer {
  return Buffer.from(body);
}

function freezeOutcome(
  status: number,
  headers: OutcomeHeaders,
  body: Buffer | undefined,
  closeConnection: boolean,
): Outcome {
  return Object.freeze({ status, headers, body, closeConnection });
}

function jsonHeaders(body: Buffer): OutcomeHeaders {
  return Object.freeze({ "Content-Type": JSON_CONTENT_TYPE, "Content-Length": String(body.length) });
}
