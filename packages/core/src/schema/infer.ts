import type { z } from "zod";

/** Any Zod 4 schema, from `zod` or `zod/mini`. */
export type InputSchema = z.core.$ZodType;

/**
 * Names of the ":name" segments of a path, such as "groupId" | "id" for "/groups/:groupId/items/:id".
 * A path typed as string gives string, since its names are not known. For a union of paths, only the
 * names that every path has: `flag ? "/:id" : "/all"` has no `id` when the second one is taken.
 */
export type ParamNames<Path extends string> = string extends Path
  ? string
  : (Path extends string ? (names: NamesOf<Path>) => void : never) extends (names: infer Common) => void
    ? Common & string
    : never;

type NamesOf<Path extends string> = Path extends `${string}:${infer Rest}`
  ? Rest extends `${infer Name}/${infer Tail}`
    ? Name | NamesOf<Tail>
    : Rest
  : never;

/**
 * What the handler and `who` receive as `input`. A missing schema means no data is accepted there,
 * so `query` is an empty object and `body` is undefined, except for `params`: each path parameter
 * named in N is then a string.
 */
export interface InferInput<P, Q, B, N extends string = never> {
  params: P extends InputSchema ? z.output<P> : [N] extends [never] ? Record<string, never> : Record<N, string>;
  query: Q extends InputSchema ? z.output<Q> : Record<string, never>;
  body: B extends InputSchema ? z.output<B> : undefined;
}
