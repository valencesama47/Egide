import { describe, expect, it } from "vitest";
import {
  emptyOutcome,
  errorOutcome,
  jsonOutcome,
  notFoundOutcome,
  rateLimitedOutcome,
  unavailableOutcome,
} from "../src/outcome.js";

const JSON_TYPE = "application/json; charset=utf-8";

describe("outcomes", () => {
  it("builds the canonical 404", () => {
    expect(notFoundOutcome()).toEqual({
      status: 404,
      headers: { "Content-Type": JSON_TYPE, "Content-Length": "21" },
      body: Buffer.from('{"error":"not_found"}'),
    });
  });

  it.each([
    ["invalid_input", 400],
    ["unauthenticated", 401],
    ["forbidden", 403],
    ["internal", 500],
  ] as const)("serializes %s with status %i", (code, status) => {
    const outcome = errorOutcome(code);

    expect(outcome.status).toBe(status);
    expect(outcome.body?.toString()).toBe(`{"error":"${code}"}`);
  });

  it("freezes outcomes and their headers", () => {
    const outcome = notFoundOutcome();

    expect(Object.isFrozen(outcome)).toBe(true);
    expect(Object.isFrozen(outcome.headers)).toBe(true);
  });

  it("gives each error outcome its own copy of the body", () => {
    const first = notFoundOutcome();
    first.body?.fill(0);

    expect(notFoundOutcome().body?.toString()).toBe('{"error":"not_found"}');
  });

  it.each([
    [1, "1"],
    [1_000, "1"],
    [1_001, "2"],
    [59_500, "60"],
    [0, "1"],
    [-5, "1"],
    [Number.NaN, "1"],
    [Number.POSITIVE_INFINITY, "1"],
  ])("sets Retry-After for a retry in %d ms to %s", (retryAfterMs, seconds) => {
    const outcome = rateLimitedOutcome(retryAfterMs);

    expect(outcome.status).toBe(429);
    expect(outcome.headers).toEqual({ "Content-Type": JSON_TYPE, "Content-Length": "24", "Retry-After": seconds });
    expect(outcome.body?.toString()).toBe('{"error":"rate_limited"}');
  });

  it("answers 503 with a Retry-After that follows the rules of a 429", () => {
    const outcome = unavailableOutcome(2_000);

    expect(outcome.status).toBe(503);
    expect(outcome.headers).toEqual({ "Content-Type": JSON_TYPE, "Content-Length": "23", "Retry-After": "2" });
    expect(outcome.body?.toString()).toBe('{"error":"unavailable"}');
    expect(unavailableOutcome(Number.NaN).headers["Retry-After"]).toBe("1");
    expect(Object.isFrozen(outcome)).toBe(true);
  });

  it("serializes a JSON body after the reply headers", () => {
    const outcome = jsonOutcome(201, { id: 1 }, { Location: "/x" });

    expect(Object.keys(outcome.headers)).toEqual(["Location", "Content-Type", "Content-Length"]);
    expect(outcome.body?.toString()).toBe('{"id":1}');
  });

  it("refuses a value that serializes to nothing", () => {
    expect(() => jsonOutcome(200, Symbol("x"))).toThrow("egide: handler result is not serializable to JSON");
  });

  it("builds an empty outcome", () => {
    expect(emptyOutcome(204)).toEqual({ status: 204, headers: {}, body: undefined });
  });
});
