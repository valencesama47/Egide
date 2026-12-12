import { describe, expect, it } from "vitest";
import { emptyOutcome, errorOutcome, jsonOutcome, notFoundOutcome, rateLimitedOutcome } from "../src/outcome.js";

const JSON_TYPE = "application/json; charset=utf-8";

describe("outcomes", () => {
  it("builds the canonical 404", () => {
    expect(notFoundOutcome()).toEqual({
      status: 404,
      headers: { "Content-Type": JSON_TYPE, "Content-Length": "21" },
      body: Buffer.from('{"error":"not_found"}'),
      closeConnection: false,
    });
  });

  it.each([
    ["invalid_input", 400],
    ["unauthenticated", 401],
    ["forbidden", 403],
    ["internal", 500],
  ] as const)("serializes %s with status %i", (code, status) => {
    const outcome = errorOutcome(code, true);

    expect(outcome.status).toBe(status);
    expect(outcome.body?.toString()).toBe(`{"error":"${code}"}`);
    expect(outcome.closeConnection).toBe(false);
    expect(errorOutcome(code, false).closeConnection).toBe(true);
  });

  it("never closes the connection on a 404, so it stays identical to an unknown route", () => {
    expect(errorOutcome("not_found", false)).toEqual(notFoundOutcome());
    expect(errorOutcome("not_found", true)).toEqual(notFoundOutcome());
  });

  it("closes the connection on a 429", () => {
    expect(rateLimitedOutcome(1_000).closeConnection).toBe(true);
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
  ])("sets Retry-After for a reset in %d ms to %s", (resetMs, seconds) => {
    const outcome = rateLimitedOutcome(resetMs);

    expect(outcome.status).toBe(429);
    expect(outcome.headers).toEqual({ "Content-Type": JSON_TYPE, "Content-Length": "24", "Retry-After": seconds });
    expect(outcome.body?.toString()).toBe('{"error":"rate_limited"}');
  });

  it("serializes a JSON body after the reply headers", () => {
    const outcome = jsonOutcome(201, { id: 1 }, { Location: "/x" });

    expect(Object.keys(outcome.headers)).toEqual(["Location", "Content-Type", "Content-Length"]);
    expect(outcome.closeConnection).toBe(false);
    expect(outcome.body?.toString()).toBe('{"id":1}');
  });

  it("refuses a value that serializes to nothing", () => {
    expect(() => jsonOutcome(200, Symbol("x"))).toThrow("egide: handler result is not serializable to JSON");
  });

  it("builds an empty outcome", () => {
    expect(emptyOutcome(204)).toEqual({ status: 204, headers: {}, body: undefined, closeConnection: false });
  });
});
