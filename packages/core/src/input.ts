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
  safeParseAsync(value: unknown): Promise<ParseResult>;
}

const MAX_ISSUES = 10;

/**
 * Validates params, query and body against the route schemas. A missing schema accepts no data. Issue
 * paths start with the slot name and hold schema keys and array indexes, never a client-sent key: Zod
 * reports undeclared keys of a strict object in `keys`, which are only counted. The one exception is
 * a path set by the application itself in a refine or superRefine (`ctx.addIssue({ path })`), which
 * is logged as given. Throws when a schema callback (refine, transform) throws.
 */
export async function validateInput(schemas: RouteSchemas, raw: RawInput): Promise<InputCheck> {
  const params = await validateRecord(schemas.params, raw.params, "params");
  const query = await validateRecord(schemas.query, raw.query, "query");
  const body = await validateBody(schemas.body, raw.body);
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

async function validateRecord(
  schema: InputSchema | undefined,
  value: Readonly<Record<string, unknown>>,
  slot: "params" | "query",
): Promise<SlotResult> {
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

async function validateBody(schema: InputSchema | undefined, body: ReceivedBody): Promise<SlotResult> {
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

async function parse(schema: InputSchema, value: unknown, slot: string): Promise<SlotResult> {
  const result = await (schema as unknown as ParsableSchema).safeParseAsync(value);
  if (result.success) {
    return { value: result.data, issues: [], unknownKeys: 0 };
  }
  const { issues } = result.error;
  return {
    value: undefined,
    issues: issues.map((issue) => ({ path: [slot, ...issue.path.filter(isPathSegment)], code: issue.code })),
    unknownKeys: sumUnknownKeys(issues),
  };
}

function sumUnknownKeys(issues: readonly ParseIssue[]): number {
  return issues.reduce((sum, issue) => sum + unknownKeysOf(issue), 0);
}

// In a union, every option reports the keys it does not declare, so a key refused by all options
// would count once per option. The option with the fewest unknown keys is the closest match, and
// only its count is kept.
function unknownKeysOf(issue: ParseIssue): number {
  if (issue.code === "unrecognized_keys") {
    return issue.keys?.length ?? 0;
  }
  if (issue.code === "invalid_union" && issue.errors !== undefined && issue.errors.length > 0) {
    return Math.min(...issue.errors.map(sumUnknownKeys));
  }
  return 0;
}

function isPathSegment(segment: PropertyKey): segment is string | number {
  return typeof segment !== "symbol";
}
