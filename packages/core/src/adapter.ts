// Entry point for framework adapters such as @egide-js/express, not for application code.
export type { CoreOptions, RateLimit, ResolvedCoreOptions, ResolvedRateLimit } from "./options.js";
export type { ProxyTrust, TrustProxy } from "./ip.js";
export type { LogWriter } from "./logger.js";
export type { RequestStore, StoreGuard, StoreGuardOptions, StoreResult } from "./store/store-guard.js";
export type { CompiledRoute, RouteDefinition, RouteInput, RouteMethod, RouteSchemas } from "./route.js";
export type { InputSlot } from "./schema/strict-check.js";
export { resolveCoreOptions, resolveRateLimit } from "./options.js";
export { parseDuration } from "./duration.js";
export { hashActor, hashIp } from "./hash.js";
export { ipRateKey, parseTrustProxy, resolveClientIp } from "./ip.js";
export { createJsonLogger } from "./logger.js";
export { readReply } from "./reply.js";
export { createStoreGuard } from "./store/store-guard.js";
export { defineRoute } from "./route.js";
export { assertStrictSchema } from "./schema/strict-check.js";
