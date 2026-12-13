import type {
  $ZodArrayDef,
  $ZodDefaultDef,
  $ZodIntersectionDef,
  $ZodLazyDef,
  $ZodLazyInternals,
  $ZodNonOptionalDef,
  $ZodNullableDef,
  $ZodObjectDef,
  $ZodOptionalDef,
  $ZodPipeDef,
  $ZodPrefaultDef,
  $ZodReadonlyDef,
  $ZodTupleDef,
  $ZodTypeDef,
  $ZodUnionDef,
} from "zod/v4/core";

export type InputSlot = "params" | "query" | "body";

type WalkedDef =
  | $ZodObjectDef
  | $ZodArrayDef
  | $ZodTupleDef
  | $ZodUnionDef
  | $ZodIntersectionDef
  | $ZodOptionalDef
  | $ZodNullableDef
  | $ZodNonOptionalDef
  | $ZodDefaultDef
  | $ZodPrefaultDef
  | $ZodReadonlyDef
  | $ZodPipeDef
  | $ZodLazyDef;

// Values that cannot carry undeclared keys. "never" and "void" accept nothing, so they are harmless anywhere.
const LEAF_TYPES: ReadonlySet<string> = new Set([
  "string",
  "number",
  "bigint",
  "boolean",
  "date",
  "enum",
  "literal",
  "nan",
  "null",
  "undefined",
  "void",
  "never",
  "template_literal",
]);

const REFUSED_TYPES: ReadonlyMap<string, string> = new Map([
  ["record", "is a z.record, which accepts any key: declare each key with z.strictObject"],
  ["map", "is a z.map, which JSON input never produces: use z.strictObject or z.array"],
  ["set", "is a z.set, which JSON input never produces: use z.array"],
  ["any", "is z.any: declare the expected type"],
  ["unknown", "is z.unknown: declare the expected type"],
  ["custom", "is z.custom or z.instanceof, which Egide cannot inspect: use a Zod type with .refine()"],
  ["transform", "is a bare z.transform, which accepts any input: put .transform() after a schema"],
  ["file", "is z.file, which JSON input never produces"],
  ["symbol", "is z.symbol, which JSON input never produces"],
  ["promise", "is z.promise, which JSON input never produces"],
  ["function", "is z.function, which JSON input never produces"],
  ["success", "is z.success, which accepts any input"],
  // The catch callback sees the raw input and its result is not revalidated, so it can return
  // undeclared keys; even a constant fallback turns a refused input into a silent success.
  ["catch", "uses .catch(), which hides invalid input: use .optional() or .default()"],
]);

// Far above any real input shape. A schema built by a factory that calls itself inside z.lazy makes
// a new node on each call, so the visited set never stops it and only this bound does.
const MAX_DEPTH = 64;

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/**
 * Throws when a schema could let an undeclared field reach the handler, holds an async callback, or is
 * recursive and built with zod/mini, which takes exponential time on nested input. Runs once per route at
 * declaration time. Unknown def types are refused, so a new Zod type cannot slip through until it is
 * reviewed here. `params` and `query` must also be an object at the top level, since Egide checks
 * their keys itself. `routeId` only prefixes the error message.
 */
export function assertStrictSchema(schema: unknown, slot: InputSlot, routeId?: string): void {
  const prefix = routeId === undefined ? "egide: " : `egide: ${routeId}: `;
  try {
    if (slot !== "body") {
      topLevelObject(schema, slot);
    }
    const state: WalkState = { visited: new Set(), ancestors: new Set(), recursive: false, slot };
    walk(schema, slot, state, 0);
    if (state.recursive && state.unmemoized !== undefined) {
      throw new SchemaError(
        `${state.unmemoized} uses zod/mini in a recursive schema, which a small nested input can block: use zod instead`,
      );
    }
  } catch (error) {
    if (error instanceof SchemaError) {
      throw new Error(prefix + error.message, { cause: error });
    }
    throw error;
  }
}

/** Keys of a `params` or `query` schema. Call it only after assertStrictSchema accepted the schema. */
export function topLevelKeys(schema: unknown, slot: Exclude<InputSlot, "body">): readonly string[] {
  return Object.keys(topLevelObject(schema, slot).shape);
}

// Internal marker, so assertStrictSchema only rewrites its own messages and lets anything else through.
class SchemaError extends Error {}

interface WalkState {
  visited: Set<unknown>;
  /** Composite nodes from the root to the current one; meeting one of them again is a cycle. */
  ancestors: Set<unknown>;
  recursive: boolean;
  /** Location of the first composite node that was not built by classic zod. */
  unmemoized?: string;
  slot: InputSlot;
}

function walk(node: unknown, location: string, state: WalkState, depth: number): void {
  const def = readDef(node, location);
  if (state.visited.has(node)) {
    state.recursive ||= state.ancestors.has(node);
    return;
  }
  if (depth > MAX_DEPTH) {
    throw new SchemaError(`${state.slot} is too deep or recursive without a shared z.lazy`);
  }
  state.visited.add(node);
  refuseAsyncChecks(def, location);
  if (LEAF_TYPES.has(def.type)) {
    return;
  }
  const refusal = REFUSED_TYPES.get(def.type);
  if (refusal !== undefined) {
    throw new SchemaError(`${location} ${refusal}`);
  }
  if (!isClassic(node)) {
    state.unmemoized ??= location;
  }
  state.ancestors.add(node);
  walkComposite(node, def as WalkedDef, location, state, depth + 1);
  state.ancestors.delete(node);
}

function walkComposite(node: unknown, def: WalkedDef, location: string, state: WalkState, depth: number): void {
  const type: string = def.type;
  switch (def.type) {
    case "object":
      walkObject(def, location, state, depth);
      return;
    case "array":
      walk(def.element, `${location}[]`, state, depth);
      return;
    case "tuple":
      def.items.forEach((item, index) => {
        walk(item, `${location}[${String(index)}]`, state, depth);
      });
      if (def.rest !== null) {
        walk(def.rest, `${location}[]`, state, depth);
      }
      return;
    case "union":
      for (const option of def.options) {
        walk(option, location, state, depth);
      }
      return;
    case "intersection":
      walk(def.left, location, state, depth);
      walk(def.right, location, state, depth);
      return;
    case "optional":
    case "nullable":
    case "nonoptional":
    case "default":
    case "prefault":
    case "readonly":
      // The .default() value is not revalidated by Zod. It is a developer constant, not client data.
      walk(def.innerType, location, state, depth);
      return;
    case "pipe":
      walkPipe(def, location, state, depth);
      return;
    case "lazy":
      // innerType is the getter result cached by Zod, so this checks the schema that parses requests.
      walk((node as { _zod: $ZodLazyInternals })._zod.innerType, location, state, depth);
      return;
    default:
      throw new SchemaError(`${location} uses the Zod type "${type}", which Egide does not support in input schemas`);
  }
}

function walkObject(def: $ZodObjectDef, location: string, state: WalkState, depth: number): void {
  // z.object leaves catchall unset (strips unknown keys); z.looseObject and .catchall() set another type.
  if (def.catchall === undefined || readDef(def.catchall, location).type !== "never") {
    throw new SchemaError(`${location} must be a z.strictObject, so that unknown keys are refused`);
  }
  for (const [key, value] of Object.entries(def.shape)) {
    walk(value, childLocation(location, key), state, depth);
  }
}

// A transform is only safe next to a schema that checks the value: .transform() after one, or the
// preprocess step of z.preprocess() before one.
function walkPipe(def: $ZodPipeDef, location: string, state: WalkState, depth: number): void {
  const inIsTransform = readDef(def.in, location).type === "transform";
  const outIsTransform = readDef(def.out, location).type === "transform";
  if (inIsTransform && outIsTransform) {
    throw new SchemaError(`${location} pipes a transform into a transform, which accepts any input`);
  }
  for (const side of [def.in, def.out]) {
    refuseAsync((side._zod.def as { transform?: unknown }).transform, `${location} uses an async transform`);
  }
  if (!inIsTransform) {
    walk(def.in, location, state, depth);
  }
  if (!outIsTransform) {
    walk(def.out, location, state, depth);
  }
}

// Best effort, to fail at startup: a plain function that returns a promise, or an async superRefine,
// is only seen when it runs, and the request then gets a 500.
function refuseAsyncChecks(def: $ZodTypeDef, location: string): void {
  for (const check of def.checks ?? []) {
    refuseAsync((check._zod.def as { fn?: unknown }).fn, `${location} uses an async refine`);
  }
}

function refuseAsync(callback: unknown, problem: string): void {
  if (Object.prototype.toString.call(callback) === "[object AsyncFunction]") {
    throw new SchemaError(`${problem}, which Egide does not support: do the check in who or in the handler`);
  }
}

function topLevelObject(schema: unknown, slot: Exclude<InputSlot, "body">): $ZodObjectDef {
  const def = readDef(schema, slot);
  if (def.type === "object") {
    return def as $ZodObjectDef;
  }
  if (def.type === "pipe") {
    return topLevelObject((def as $ZodPipeDef).in, slot);
  }
  throw new SchemaError(`${slot} must be a z.strictObject at the top level`);
}

function readDef(node: unknown, location: string): $ZodTypeDef {
  const internals: unknown = isObject(node) ? (node as { _zod?: unknown })._zod : undefined;
  const def: unknown = isObject(internals) ? (internals as { def?: unknown }).def : undefined;
  if (!isObject(def) || typeof (def as { type?: unknown }).type !== "string") {
    throw new SchemaError(`${location} is not a Zod 4 schema`);
  }
  return def as $ZodTypeDef;
}

// Only classic zod turns on the cache that keeps the parsing of recursive schemas linear.
function isClassic(node: unknown): boolean {
  const traits: unknown = (node as { _zod: { traits?: unknown } })._zod.traits;
  return traits instanceof Set && traits.has("ZodType");
}

function childLocation(location: string, key: string): string {
  return IDENTIFIER.test(key) ? `${location}.${key}` : `${location}[${JSON.stringify(key)}]`;
}

function isObject(value: unknown): value is object {
  return (typeof value === "object" || typeof value === "function") && value !== null;
}
