import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createJsonLogger, type LogEvent } from "../src/logger.js";
import type { Incident } from "../src/types.js";

const at = "2026-12-11T10:00:00.000Z";

const incident: Incident = {
  id: "inc-1",
  at,
  route: "GET /accounts/:id",
  actorHash: "9bd910f9b65ebd4114072333d5b4d27f",
  signal: "access.denied",
  score: 25,
  action: "log",
  mode: "enforce",
};

function capture(): { lines: string[]; log: (event: LogEvent) => void } {
  const lines: string[] = [];
  return { lines, log: createJsonLogger((line) => lines.push(line)) };
}

function logOnce(event: LogEvent): unknown {
  const { lines, log } = capture();
  log(event);
  expect(lines).toHaveLength(1);
  expect(lines[0]?.endsWith("\n")).toBe(true);
  expect(lines[0]?.indexOf("\n")).toBe((lines[0]?.length ?? 0) - 1);
  return JSON.parse(lines[0] ?? "");
}

describe("createJsonLogger", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("writes which limit was passed", () => {
    const event = { type: "incident", ...incident, signal: "limit.exceeded", limit: "ip" } as const;
    expect(logOnce(event)).toEqual(event);
  });

  it("writes an incident with its allowlisted fields", () => {
    expect(logOnce({ type: "incident", ...incident })).toEqual({ type: "incident", ...incident });
  });

  it("drops fields outside the allowlist", () => {
    const event = {
      type: "incident",
      ...incident,
      body: { password: "hunter2" },
      headers: { authorization: "Bearer token" },
      query: { q: "value" },
    } as LogEvent;
    const line = JSON.stringify(logOnce(event));
    expect(line).not.toContain("hunter2");
    expect(line).not.toContain("Bearer");
    expect(line).not.toContain("value");
  });

  it("keeps at most 10 input issues, with path and code only", () => {
    const issues = Array.from({ length: 12 }, (_, index) => ({
      path: ["items", index],
      code: "invalid_type",
      message: "Expected string, received secret-value",
    }));
    const record = logOnce({ type: "incident", ...incident, signal: "input.invalid", issues, unknownKeys: 2 }) as {
      issues: unknown[];
      issueCount: number;
      unknownKeys: number;
    };
    expect(record.issues).toHaveLength(10);
    expect(record.issueCount).toBe(12);
    expect(record.issues[0]).toEqual({ path: ["items", 0], code: "invalid_type" });
    expect(record.unknownKeys).toBe(2);
    expect(JSON.stringify(record)).not.toContain("secret-value");
  });

  it("keeps the issue count given by the caller", () => {
    const issues = [{ path: ["name"], code: "too_big" }];
    const record = logOnce({ type: "incident", ...incident, signal: "input.invalid", issues, issueCount: 40 });
    expect(record).toMatchObject({ issueCount: 40, issues });
  });

  it("writes store.unavailable", () => {
    expect(logOnce({ type: "store.unavailable", at })).toEqual({ type: "store.unavailable", at });
  });

  it.each(["egide.unguarded_route", "egide.body_already_parsed"] as const)(
    "writes %s with its route",
    (type) => {
      expect(logOnce({ type, at, route: "GET /accounts/:id" })).toEqual({ type, at, route: "GET /accounts/:id" });
    },
  );

  it("writes only the error name for internal.error", () => {
    const error = new TypeError("cannot read token abc123");
    const record = logOnce({ type: "internal.error", at, route: "GET /accounts/:id", stage: "who", error });
    expect(record).toEqual({ type: "internal.error", at, route: "GET /accounts/:id", stage: "who", error: { name: "TypeError" } });
  });

  it("writes only the error name for app.error", () => {
    const record = logOnce({ type: "app.error", at, error: new TypeError("cannot read token abc123") });
    expect(record).toEqual({ type: "app.error", at, error: { name: "TypeError" } });
  });

  it("names a thrown non-Error value without printing it", () => {
    const record = logOnce({ type: "internal.error", at, route: "GET /", stage: "handler", error: "token abc123" });
    expect(JSON.stringify(record)).not.toContain("abc123");
    expect(record).toMatchObject({ error: { name: "NonError" } });
  });

  it.each([
    ["token=abc", "Error"],
    ["", "Error"],
    ["a".repeat(65), "Error"],
    ["ValidationError", "ValidationError"],
    ["$Internal_2", "$Internal_2"],
  ])("prints the error name %j as %j", (name, expected) => {
    const error = new Error("message");
    error.name = name;
    const record = logOnce({ type: "internal.error", at, route: "GET /", stage: "handler", error });
    expect(record).toMatchObject({ error: { name: expected } });
  });

  it("keeps the name of an error from another realm", () => {
    const error: unknown = runInNewContext('new RangeError("token abc123")');
    expect(error instanceof Error).toBe(false);
    const record = logOnce({ type: "internal.error", at, route: "GET /", stage: "handler", error });
    expect(record).toMatchObject({ error: { name: "RangeError" } });
    expect(JSON.stringify(record)).not.toContain("abc123");
  });

  it("falls back to Error when reading the name throws", () => {
    const error = new Error("message");
    Object.defineProperty(error, "name", {
      get() {
        throw new Error("getter");
      },
    });
    const record = logOnce({ type: "internal.error", at, route: "GET /", stage: "identify", error });
    expect(record).toMatchObject({ error: { name: "Error" } });
  });

  it("writes to stdout by default", () => {
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    createJsonLogger()({ type: "store.unavailable", at });
    expect(write).toHaveBeenCalledWith(`{"type":"store.unavailable","at":"${at}"}\n`);
  });
});
