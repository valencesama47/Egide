import type { InputIssue } from "./logger.js";
import type { RouteInput, RouteSchemas } from "./route.js";
import type { InputSchema } from "./schema/infer.js";

/**
 * The request body as read by the adapter, which owns parsing and the size limit. Bad JSON, a body
 * over the limit or a non-JSON content type with a non-empty body are all "invalid". "aborted" means
 * the client left before the end of the body.
 */
export type BodyResult =
  | { readonly kind: "empty" }
  | { readonly kind: "json"; readonly value: unknown }
  | { readonly kind: "invalid" }
  | { readonly kind: "aborted" };

type ReceivedBody = Exclude<BodyResult, { kind: "aborted" }>;

export interface RawInput {
  readonly params: Readonly<Record<string, unknown>>;
  readonly query: Readonly<Record<string, unknown>>;
  readonly body: ReceivedBody;
}

export interface InputFailure {
  readonly issues: readonly InputIssue[];
  readonly issueCount: number;
  readonly unknownKeys: number;
}

export type InputCheck = { readonly ok: true; readonly input: RouteInput } | ({ readonly ok: false } & InputFailure);

interface SlotResult {
  readonly value: unknown;
  readonly issues: readonly InputIssue[];
  readonly unknownKeys: number;
}

// The part of the Zod 4 issue shape read here. Core imports Zod types only, so parsing goes through
// the schema's own method, which both `zod` and `zod/mini` schemas have.
interface ParseIssue {
  readonly code: string;
  readonly path: readonly PropertyKey[];
  readonly keys?: readonly string[];
  /** On invalid_union: the issues of each option. */
  readonly errors?: readonly (readonly ParseIssue[])[];
}

type ParseResult =
  | { readonly success: true; readonly data: unknown }
  | { readonly success: false; readonly error: { readonly issues: readonly ParseIssue[] } };

interface ParsableSchema {
  safeParse(value: unknown): ParseResult;
}

const MAX_ISSUES = 10;

/**
 * Validates params, query and body against the route schemas. A missing schema accepts no data, except
 * for params: the path parameters are then accepted as strings. Issue
 * paths start with the slot name and hold schema keys and array indexes, never a client-sent key: Zod
 * reports undeclared keys of a strict object in `keys`, which are only counted. The one exception is
 * a path set by the application itself in a refine or superRefine (`ctx.addIssue({ path })`), which
 * is logged as given. Throws when a schema callback (refine, transform) throws or
 * returns a promise.
 */
export function validateInput(schemas: RouteSchemas, raw: RawInput, paramNames: readonly string[]): InputCheck {
  const params =
    schemas.params === undefined && paramNames.length > 0
      ? validatePathStrings(raw.params, paramNames)
      : validateRecord(schemas.params, raw.params, "params");
  const query = validateRecord(schemas.query, raw.query, "query");
  const body = validateBody(schemas.body, raw.body);
  const issues = [...params.issues, ...query.issues, ...body.issues];
  if (issues.length === 0) {
    return {
      ok: true,
      input: { params: params.value as RouteInput["params"], query: query.value as RouteInput["query"], body: body.value },
    };
  }
  return {
    ok: false,
    issues: issues.slice(0, MAX_ISSUES),
    issueCount: issues.length,
    unknownKeys: params.unknownKeys + query.unknownKeys + body.unknownKeys,
  };
}

function validateRecord(
  schema: InputSchema | undefined,
  value: Readonly<Record<string, unknown>>,
  slot: "params" | "query",
): SlotResult {
  if (schema !== undefined) {
    return parse(schema, value, slot);
  }
  const unknownKeys = Object.keys(value).length;
  if (unknownKeys === 0) {
    // A fresh object each time: the handler may write to its input.
    return { value: {}, issues: [], unknownKeys: 0 };
  }
  return { value: undefined, issues: [{ path: [slot], code: "unrecognized_keys" }], unknownKeys };
}

// The adapter fills params from the path, so anything else is a bug there, refused like an
// undeclared key rather than passed on.
function validatePathStrings(value: Readonly<Record<string, unknown>>, paramNames: readonly string[]): SlotResult {
  const unknownKeys = Object.keys(value).filter((key) => !paramNames.includes(key)).length;
  const issues: InputIssue[] = [];
  // Read once per name, so a getter cannot pass the check with one value and be copied with another.
  // A fresh object each time: the handler may write to its input.
  const copy: Record<string, string> = {};
  for (const name of paramNames) {
    const param: unknown = Object.hasOwn(value, name) ? value[name] : undefined;
    if (typeof param === "string") {
      Object.defineProperty(copy, name, { value: param, enumerable: true, writable: true, configurable: true });
    } else {
      issues.push({ path: ["params", name], code: "invalid_type" });
    }
  }
  if (unknownKeys > 0) {
    issues.push({ path: ["params"], code: "unrecognized_keys" });
  }
  return issues.length > 0 ? { value: undefined, issues, unknownKeys } : { value: copy, issues: [], unknownKeys: 0 };
}

function validateBody(schema: InputSchema | undefined, body: ReceivedBody): SlotResult {
  if (body.kind === "invalid") {
    return { value: undefined, issues: [{ path: ["body"], code: "invalid_body" }], unknownKeys: 0 };
  }
  if (schema !== undefined) {
    return parse(schema, body.kind === "json" ? body.value : undefined, "body");
  }
  return body.kind === "json"
    ? { value: undefined, issues: [{ path: ["body"], code: "unexpected_body" }], unknownKeys: 0 }
    : { value: undefined, issues: [], unknownKeys: 0 };
}

function parse(schema: InputSchema, value: unknown, slot: string): SlotResult {
  const result = safeParse(schema as unknown as ParsableSchema, value);
  if (result.success) {
    return { value: result.data, issues: [], unknownKeys: 0 };
  }
  const { issues } = result.error;
  return {
    value: undefined,
    issues: issues.map((issue) => ({ path: [slot, ...issue.path.filter(isPathSegment)], code: issue.code })),
    unknownKeys: countUnknownKeys(issues),
  };
}

// Never safeParseAsync: in Zod 4.5 to 4.6 at least, when two union options share a recursive schema
// with an async check, the second one takes the unfinished result of the first as valid, so refused
// input is accepted.
function safeParse(schema: ParsableSchema, value: unknown): ParseResult {
  try {
    return schema.safeParse(value);
  } catch (error) {
    if (error instanceof Error && error.constructor.name === "$ZodAsyncError") {
      throw new Error("egide: an input schema holds an async check or transform: do it in who or in the handler", { cause: error });
    }
    throw error;
  }
}

// In a union, every option reports the keys it does not declare, so a key refused by all options
// would count once per option. The option with the fewest unknown keys is the closest match, and
// only its count is kept.
// Zod shares issue objects between the options of nested unions: without the cache, the time would
// double with each level, and a body of 1 KB could block the process for seconds.
function countUnknownKeys(issues: readonly ParseIssue[]): number {
  const counts = new Map<ParseIssue, number>();

  function sum(list: readonly ParseIssue[]): number {
    return list.reduce((total, issue) => total + countOnce(issue), 0);
  }

  function countOnce(issue: ParseIssue): number {
    const cached = counts.get(issue);
    if (cached !== undefined) {
      return cached;
    }
    const count = countIssue(issue);
    counts.set(issue, count);
    return count;
  }

  function countIssue(issue: ParseIssue): number {
    if (issue.code === "unrecognized_keys") {
      return issue.keys?.length ?? 0;
    }
    if (issue.code === "invalid_union" && issue.errors !== undefined && issue.errors.length > 0) {
      return Math.min(...issue.errors.map(sum));
    }
    return 0;
  }

  return sum(issues);
}

function isPathSegment(segment: PropertyKey): segment is string | number {
  return typeof segment !== "symbol";
}
