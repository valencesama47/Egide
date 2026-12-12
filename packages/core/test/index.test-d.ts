import { expectTypeOf, test } from "vitest";
import { z } from "zod";
import type * as adapter from "../src/adapter.js";
import type {
  BodyResult,
  CompiledRoute,
  CoreOptions,
  InputSlot,
  LogWriter,
  Outcome,
  OutcomeHeaders,
  Pipeline,
  PipelineConfig,
  PipelineRequest,
  ProxyTrust,
  RateLimit,
  RequestStore,
  ResolvedCoreOptions,
  ResolvedRateLimit,
  RouteDefinition,
  RouteInput,
  RouteMethod,
  RouteSchemas,
  StoreGuard,
  StoreGuardOptions,
  StoreResult,
  TrustProxy,
} from "../src/adapter.js";
import { readReply } from "../src/adapter.js";
import type * as core from "../src/index.js";
import type {
  Actor,
  Duration,
  GuardMethod,
  Handler,
  HandlerContext,
  Incident,
  InferInput,
  InputIssue,
  InputIssueDetails,
  InputSchema,
  LogEvent,
  MemoryStoreOptions,
  Mode,
  ReplyHeaders,
  ReplyInit,
  RouteRules,
  Signal,
  Store,
  Who,
  WhoCheck,
} from "../src/index.js";
import { MemoryStore, notFound, reply, secret, type NotFound, type Reply, type Secret } from "../src/index.js";

test("runtime exports", () => {
  expectTypeOf<keyof typeof core>().toEqualTypeOf<"MemoryStore" | "notFound" | "reply" | "secret">();
  expectTypeOf<keyof typeof adapter>().toEqualTypeOf<
    | "assertStrictSchema"
    | "createJsonLogger"
    | "createPipeline"
    | "createSafeLog"
    | "createStoreGuard"
    | "defineRoute"
    | "errorOutcome"
    | "hashActor"
    | "hashIp"
    | "ipRateKey"
    | "notFoundOutcome"
    | "parseDuration"
    | "parseTrustProxy"
    | "readReply"
    | "resolveClientIp"
    | "resolveCoreOptions"
    | "resolveRateLimit"
  >();
});

test("readReply() narrows to the reply union", () => {
  expectTypeOf(readReply).returns.toEqualTypeOf<Reply | NotFound | undefined>();
});

// Removing a public type from either entry point breaks these imports.
test("type exports", () => {
  expectTypeOf<
    [
      Actor,
      Duration,
      GuardMethod<Actor>,
      Handler<unknown>,
      HandlerContext<Actor, unknown, "public">,
      Incident,
      InferInput<undefined, undefined, undefined>,
      InputIssue,
      InputIssueDetails,
      InputSchema,
      LogEvent,
      MemoryStoreOptions,
      Mode,
      NotFound,
      Reply,
      ReplyHeaders,
      ReplyInit<unknown>,
      RouteRules<Actor, undefined, undefined, undefined, "public">,
      Secret<string>,
      Signal,
      Store,
      Who<Actor, unknown>,
      WhoCheck<Actor, unknown>,
    ]
  >().not.toBeAny();
  expectTypeOf<
    [
      BodyResult,
      CompiledRoute,
      CoreOptions,
      InputSlot,
      LogWriter,
      Outcome,
      OutcomeHeaders,
      Pipeline<unknown>,
      PipelineConfig<unknown>,
      PipelineRequest<unknown>,
      ProxyTrust,
      RateLimit,
      RequestStore,
      ResolvedCoreOptions,
      ResolvedRateLimit,
      RouteDefinition,
      RouteInput,
      RouteMethod,
      RouteSchemas,
      StoreGuard,
      StoreGuardOptions,
      StoreResult<number>,
      TrustProxy,
    ]
  >().not.toBeAny();
});

test("MemoryStore implements Store", () => {
  expectTypeOf<MemoryStore>().toExtend<Store>();
});

test("secret() wraps the schema output", () => {
  const password = secret(z.string());
  expectTypeOf<z.output<typeof password>>().toEqualTypeOf<Secret<string>>();

  expectTypeOf(secret(z.coerce.number()).parse("1")).toEqualTypeOf<Secret<number>>();

  const body = z.strictObject({ password, label: z.string().optional() }).parse({});
  expectTypeOf(body.password).toEqualTypeOf<Secret<string>>();
  expectTypeOf(body.password.reveal()).toEqualTypeOf<string>();
});

test("reply() infers its body", () => {
  expectTypeOf(reply({ status: 201, body: { id: "1" } })).toEqualTypeOf<Reply<{ id: string }>>();
  expectTypeOf(reply({ status: 204 })).toEqualTypeOf<Reply<undefined>>();
  expectTypeOf(reply({ status: 201, body: { id: "1" } }).body).toEqualTypeOf<{ id: string } | undefined>();
  expectTypeOf(notFound()).toEqualTypeOf<NotFound>();
});

test("reply() refuses headers that are not strings", () => {
  // @ts-expect-error header values are strings or string arrays
  reply({ status: 200, headers: { "x-count": 1 } });
});
