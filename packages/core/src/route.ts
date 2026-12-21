import { resolveRateLimit, type RateLimit, type ResolvedRateLimit } from "./options.js";
import type { InferInput, InputSchema, ParamNames } from "./schema/infer.js";
import { assertStrictSchema, topLevelKeys, type InputSlot } from "./schema/strict-check.js";
import type { Actor } from "./types.js";

export type WhoCheck<U, I> = (ctx: { user: U; input: I }) => boolean | Promise<boolean>;

/**
 * "public" lets anonymous callers in, "identified" lets in any identified user and nothing more;
 * a function must return exactly true for the request to go on.
 */
export type Who<U, I> = "public" | "identified" | WhoCheck<U, I>;

export interface RouteRules<
  U extends Actor,
  P extends InputSchema | undefined,
  Q extends InputSchema | undefined,
  B extends InputSchema | undefined,
  W extends Who<U, InferInput<P, Q, B, N>>,
  N extends string = never,
> {
  /**
   * Zod schemas. Declaring input before who is the documented order, but inference does not depend
   * on it: who is a context-sensitive function, so TypeScript infers the schemas first.
   */
  input?: { params?: P; query?: Q; body?: B };
  who: W;
  limit?: RateLimit;
}

/**
 * `user` is null only on a public route with an anonymous caller. Nullable as soon as W may be
 * "public", so a who chosen at runtime (`flag ? "public" : isAdmin`) cannot hide a null user.
 */
export type HandlerContext<U, I, W> = "public" extends W ? { user: U | null; input: I } : { user: U; input: I };

/**
 * Return a value (200, JSON), undefined (204), reply() or notFound(), directly or through a promise.
 * A thrown value is a 500, unless the mapError option turns it into a response.
 */
export type Handler<Ctx> = (ctx: Ctx) => unknown;

/**
 * Path parameters of a route: those of its own path, plus those of the prefix when the prefix type is
 * a literal. A prefix typed as string, as in `Guard<User>`, adds none, although they are still
 * present at run time.
 */
export type RouteParamNames<Prefix extends string, Path extends string> =
  | ParamNames<Path>
  | (string extends Prefix ? never : ParamNames<Prefix>);

/**
 * Route declaration method of an adapter, such as `guard().get`. One signature with a conditional
 * context and no overloads: a missing `who` then fails on the rules argument with "Property 'who' is
 * missing" (TS2741 in TypeScript 7, wrapped in TS2345 by TypeScript 6), instead of an unhelpful
 * "No overload matches this call" (TS2769). Path comes after the schemas, so that explicit type
 * arguments such as `get<undefined, undefined, typeof body>` keep working; it then defaults to string.
 */
export type GuardMethod<U extends Actor, Prefix extends string = string> = <
  P extends InputSchema | undefined = undefined,
  Q extends InputSchema | undefined = undefined,
  B extends InputSchema | undefined = undefined,
  Path extends string = string,
  W extends Who<U, InferInput<P, Q, B, RouteParamNames<Prefix, Path>>> = Who<
    U,
    InferInput<P, Q, B, RouteParamNames<Prefix, Path>>
  >,
>(
  path: Path,
  rules: RouteRules<U, P, Q, B, W, RouteParamNames<Prefix, Path>>,
  handler: Handler<HandlerContext<U, InferInput<P, Q, B, RouteParamNames<Prefix, Path>>, W>>,
) => void;

export type RouteMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface RouteDefinition {
  method: RouteMethod;
  /** Full pattern, prefix included, in the adapter's path syntax. Only used to build the route id. */
  pattern: string;
  /** Path parameter names, parsed from the pattern by the adapter, which owns the path syntax. */
  paramNames: readonly string[];
  /** Unknown on purpose: rules and handler may come from JavaScript code, so defineRoute checks them. */
  rules: unknown;
  handler: unknown;
}

/** Input once validated. The schema types are lost at this level; the typed view is InferInput. */
export interface RouteInput {
  params: Record<string, unknown>;
  query: Record<string, unknown>;
  body: unknown;
}

export interface RouteSchemas {
  readonly params: InputSchema | undefined;
  readonly query: InputSchema | undefined;
  readonly body: InputSchema | undefined;
}

interface CompiledRouteBase<U extends Actor> {
  readonly method: RouteMethod;
  /** "METHOD pattern", for example "GET /accounts/:id". Keys the route limit and names incidents. */
  readonly routeId: string;
  readonly paramNames: readonly string[];
  /** An undefined schema means no data is accepted in that slot. */
  readonly schemas: RouteSchemas;
  readonly limit: ResolvedRateLimit | undefined;
  /** May return a non-promise or throw synchronously when written in JavaScript. */
  readonly handler: (ctx: { user: U | null; input: RouteInput }) => unknown;
}

/** Any result other than exactly true from `who` must be treated as a denial. */
export type CompiledRoute<U extends Actor = Actor> = CompiledRouteBase<U> &
  (
    | { readonly isPublic: true; readonly who: undefined }
    | { readonly isPublic: false; readonly who: (ctx: { user: U; input: RouteInput }) => unknown }
  );

const METHODS: ReadonlySet<string> = new Set<RouteMethod>(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const RULE_KEYS: ReadonlySet<string> = new Set(["input", "who", "limit"]);
// "identified" compiles to a who that always agrees: requireUser in the pipeline has already
// answered 401 to an anonymous caller by the time who runs.
const allowIdentified = (): true => true;
const SLOTS: readonly InputSlot[] = ["params", "query", "body"];

/**
 * For adapters. Validates a route when it is declared and returns its frozen description for the
 * request pipeline. Throws on the first problem, naming the route id. Unknown keys in the rules are
 * refused, so a typo such as `limt` cannot silently drop a limit. Duplicate route ids are left to
 * the adapter, which owns the route registry.
 */
export function defineRoute<U extends Actor = Actor>(definition: RouteDefinition): CompiledRoute<U> {
  const { method, pattern, paramNames } = parseDefinition(definition);
  const routeId = `${method} ${pattern}`;
  const rules = parseRules(definition.rules, routeId);
  const schemas = parseSchemas(rules.input, routeId);
  checkParamNames(schemas.params, paramNames, routeId);
  const handler = definition.handler;
  if (typeof handler !== "function") {
    throw new Error(`egide: ${routeId}: handler must be a function`);
  }
  const base: CompiledRouteBase<U> = {
    method,
    routeId,
    paramNames,
    schemas,
    limit: rules.limit === undefined ? undefined : Object.freeze(resolveRateLimit(rules.limit, `${routeId}: limit`)),
    handler: handler as CompiledRouteBase<U>["handler"],
  };
  return Object.freeze(
    rules.who === "public"
      ? { ...base, isPublic: true as const, who: undefined }
      : {
          ...base,
          isPublic: false as const,
          who:
            rules.who === "identified"
              ? allowIdentified
              : (rules.who as (ctx: { user: U; input: RouteInput }) => unknown),
        },
  );
}

function parseDefinition(definition: RouteDefinition): Pick<RouteDefinition, "method" | "pattern" | "paramNames"> {
  const input: unknown = definition;
  if (!isRecord(input)) {
    throw new Error("egide: route definition must be an object");
  }
  const { method, pattern, paramNames } = input;
  if (typeof method !== "string" || !METHODS.has(method)) {
    throw new Error(`egide: route method must be one of ${[...METHODS].join(", ")}`);
  }
  if (typeof pattern !== "string" || !pattern.startsWith("/")) {
    throw new Error('egide: route pattern must be a string starting with "/"');
  }
  const routeId = `${method} ${pattern}`;
  if (!Array.isArray(paramNames)) {
    throw new Error(`egide: ${routeId}: paramNames must be an array`);
  }
  // Copied before validation, so later changes to the adapter's array cannot alter the route.
  const names: unknown[] = [...(paramNames as unknown[])];
  if (!names.every((name): name is string => typeof name === "string" && name !== "")) {
    throw new Error(`egide: ${routeId}: path parameter names must be non-empty strings`);
  }
  if (new Set(names).size !== names.length) {
    throw new Error(`egide: ${routeId}: a path parameter name appears twice`);
  }
  return { method: method as RouteMethod, pattern, paramNames: Object.freeze(names) };
}

function parseRules(value: unknown, routeId: string): { input: unknown; who: unknown; limit: unknown } {
  if (!isRecord(value)) {
    throw new Error(`egide: ${routeId}: rules must be an object`);
  }
  const unknownKey = Object.keys(value).find((key) => !RULE_KEYS.has(key));
  if (unknownKey !== undefined) {
    throw new Error(`egide: ${routeId}: unknown rule "${unknownKey}", expected input, who or limit`);
  }
  const { input, who, limit } = value;
  // TypeScript reports a missing who at compile time; this covers JavaScript callers.
  if (who !== "public" && who !== "identified" && typeof who !== "function") {
    throw new Error(`egide: ${routeId}: who is required and must be "public", "identified" or a function`);
  }
  return { input, who, limit };
}

function parseSchemas(input: unknown, routeId: string): RouteSchemas {
  if (input === undefined) {
    return Object.freeze({ params: undefined, query: undefined, body: undefined });
  }
  if (!isRecord(input)) {
    throw new Error(`egide: ${routeId}: input must be an object with params, query or body`);
  }
  const unknownKey = Object.keys(input).find((key) => !(SLOTS as readonly string[]).includes(key));
  if (unknownKey !== undefined) {
    throw new Error(`egide: ${routeId}: unknown input "${unknownKey}", expected params, query or body`);
  }
  const [params, query, body] = SLOTS.map((slot) => parseSchema(input[slot], slot, routeId));
  return Object.freeze({ params, query, body });
}

function parseSchema(schema: unknown, slot: InputSlot, routeId: string): InputSchema | undefined {
  if (schema === undefined) {
    return undefined;
  }
  assertStrictSchema(schema, slot, routeId);
  return schema as InputSchema;
}

// Without a schema, the path parameters are accepted as strings.
function checkParamNames(schema: InputSchema | undefined, paramNames: readonly string[], routeId: string): void {
  if (schema === undefined) {
    return;
  }
  if (paramNames.length === 0) {
    throw new Error(`egide: ${routeId}: input.params is set but the path has no parameters`);
  }
  const keys = topLevelKeys(schema, "params");
  const expected = new Set(paramNames);
  if (keys.length !== expected.size || !keys.every((key) => expected.has(key))) {
    throw new Error(
      `egide: ${routeId}: input.params keys (${keys.join(", ")}) must match the path parameters (${paramNames.join(", ")})`,
    );
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
