import type { Store } from "../types.js";

export const STORE_METHODS = ["hit", "addScore", "getScore", "isolate", "isIsolated"] as const;

/** Throws unless the value has every Store method. Checked at runtime because JavaScript callers get no type errors. */
export function parseStore(value: unknown): Store {
  const record = value as Record<string, unknown> | null;
  if (typeof value !== "object" || record === null || !STORE_METHODS.every((method) => typeof record[method] === "function")) {
    throw new Error(`egide: store must implement ${STORE_METHODS.join(", ")}`);
  }
  return value as Store;
}
