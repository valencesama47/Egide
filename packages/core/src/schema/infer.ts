import type { z } from "zod";

/** Any Zod 4 schema, from `zod` or `zod/mini`. */
export type InputSchema = z.core.$ZodType;

/**
 * What the handler and `who` receive as `input`. A missing schema means no data is accepted there,
 * so `params` and `query` are empty objects and `body` is undefined.
 */
export interface InferInput<P, Q, B> {
  params: P extends InputSchema ? z.output<P> : Record<string, never>;
  query: Q extends InputSchema ? z.output<Q> : Record<string, never>;
  body: B extends InputSchema ? z.output<B> : undefined;
}
