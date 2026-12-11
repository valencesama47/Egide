import { describe, expect, it } from "vitest";
import { parseDuration } from "../src/duration.js";

describe("parseDuration", () => {
  it.each([
    ["1s", 1_000],
    ["30s", 30_000],
    ["1m", 60_000],
    ["2h", 7_200_000],
    ["010s", 10_000],
  ])("parses %s", (value, expected) => {
    expect(parseDuration(value, "per")).toBe(expected);
  });

  it.each([["0s"], ["0m"], ["1.5m"], ["-1s"], ["1d"], ["1ms"], [" 1s"], ["1s "], ["1 s"], ["s"], [""], ["1S"], ["99999999999999h"]])(
    "rejects %j",
    (value) => {
      expect(() => parseDuration(value, "limit.per")).toThrow(
        'egide: limit.per must be a duration greater than 0, such as "30s", "1m" or "2h"',
      );
    },
  );

  it.each([[60], [undefined], [null], [{}]])("rejects the non-string %j", (value) => {
    expect(() => parseDuration(value, "per")).toThrow("egide: per must be a duration");
  });
});
