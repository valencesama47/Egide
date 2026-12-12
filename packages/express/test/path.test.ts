import { describe, expect, it } from "vitest";
import { formatPath, matchKey, paramNames, parsePath } from "../src/path.js";

describe("parsePath", () => {
  it.each([
    ["/", [], "/"],
    ["/accounts", ["accounts"], "/accounts"],
    ["/accounts/", ["accounts"], "/accounts"],
    ["/accounts/:id/lines/:lineId", ["accounts", ":id", "lines", ":lineId"], "/accounts/:id/lines/:lineId"],
    ["/.well-known/a_b-c~d@1", [".well-known", "a_b-c~d@1"], "/.well-known/a_b-c~d@1"],
    ["/:$_a1", [":$_a1"], "/:$_a1"],
  ])("parses %s", (path, segments, formatted) => {
    const parsed = parsePath(path, "GET path");
    expect(parsed).toEqual(segments);
    expect(formatPath(parsed)).toBe(formatted);
  });

  it.each([
    "/files/*path",
    "/files/*",
    "/files{/:id}",
    '/:"user id"',
    "/:id.json",
    "/:from-:to",
    "/:",
    "/:1d",
    "/:__proto__",
    "/a(b)",
    "/a[b]",
    "/a+",
    "/a?",
    "/a!",
    "/a\\:b",
    "/a|b",
    "/a^",
    "/a#b",
    "/a b",
    "/a%20b",
    "/caf\u00e9",
    "/:\u00e9t\u00e9",
    "//",
    "/a//b",
    "/a//",
    "/./a",
    "/a/..",
    "/a\n",
  ])("refuses %j", (path) => {
    expect(() => parsePath(path, "GET path")).toThrow(/^egide: GET path ".*": segment ".*" is not supported/s);
  });

  it.each([["accounts"], [""], [undefined], [/x/], [["/a", "/b"]]])("refuses %j, which is not a path", (path) => {
    expect(() => parsePath(path, "guard prefix")).toThrow('egide: guard prefix must be a string starting with "/"');
  });
});

describe("paramNames", () => {
  it("lists the parameters in order", () => {
    expect(paramNames(parsePath("/t/:tenant/accounts/:id", "path"))).toEqual(["tenant", "id"]);
  });
});

describe("matchKey", () => {
  const keyOf = (path: string): string => matchKey(parsePath(path, "path"));

  it("ignores case, parameter names and a trailing slash", () => {
    expect(keyOf("/Accounts/:accountId/")).toBe(keyOf("/accounts/:ID"));
  });

  it("keeps a parameter apart from static text", () => {
    expect(keyOf("/accounts/:id")).not.toBe(keyOf("/accounts/id"));
  });
});
