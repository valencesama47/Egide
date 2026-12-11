import { expectTypeOf, test } from "vitest";
import { z } from "zod";
import type * as adapter from "../src/adapter.js";
import type {
  CoreOptions,
  LogWriter,
  ProxyTrust,
  RateLimit,
  RequestStore,
  ResolvedCoreOptions,
  ResolvedRateLimit,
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
  Incident,
  InputIssue,
  InputIssueDetails,
  LogEvent,
  MemoryStoreOptions,
  Mode,
  ReplyHeaders,
  ReplyInit,
  Signal,
  Store,
} from "../src/index.js";
import { MemoryStore, notFound, reply, secret, type NotFound, type Reply, type Secret } from "../src/index.js";

test("runtime exports", () => {
  expectTypeOf<keyof typeof core>().toEqualTypeOf<"MemoryStore" | "notFound" | "reply" | "secret">();
  expectTypeOf<keyof typeof adapter>().toEqualTypeOf<
    | "createJsonLogger"
    | "createStoreGuard"
    | "hashActor"
    | "hashIp"
    | "ipRateKey"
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
      Incident,
      InputIssue,
      InputIssueDetails,
      LogEvent,
      MemoryStoreOptions,
      Mode,
      NotFound,
      Reply,
      ReplyHeaders,
      ReplyInit<unknown>,
      Secret<string>,
      Signal,
      Store,
    ]
  >().not.toBeAny();
  expectTypeOf<
    [
      CoreOptions,
      LogWriter,
      ProxyTrust,
      RateLimit,
      RequestStore,
      ResolvedCoreOptions,
      ResolvedRateLimit,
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
