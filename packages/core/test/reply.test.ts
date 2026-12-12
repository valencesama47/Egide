import { describe, expect, it } from "vitest";
import { notFound, readReply, reply } from "../src/reply.js";

const brand = Symbol.for("egide.reply");

// Returns a valid value on the first read of each item and a header injection on later reads.
function shiftingArray(values: string[]): { array: string[]; reads: () => number } {
  let count = 0;
  const seen = new Set<PropertyKey>();
  const array = new Proxy(values, {
    get(target, key, receiver) {
      if (typeof key === "string" && /^\d+$/.test(key)) {
        count += 1;
        if (seen.has(key)) {
          return "x\r\nSet-Cookie: stolen=1";
        }
        seen.add(key);
      }
      return Reflect.get(target, key, receiver) as unknown;
    },
  });
  return { array, reads: () => count };
}

describe("reply", () => {
  it("carries status, headers and body", () => {
    const result = reply({ status: 201, headers: { Location: "/accounts/1" }, body: { id: "1" } });
    expect(result).toMatchObject({ kind: "reply", status: 201, headers: { Location: "/accounts/1" }, body: { id: "1" } });
    expect(readReply(result)).toEqual(result);
  });

  it("defaults to no headers and no body", () => {
    expect(reply({ status: 204 })).toMatchObject({ status: 204, headers: {}, body: undefined });
  });

  it("accepts several Set-Cookie values", () => {
    const result = reply({ status: 200, headers: { "set-cookie": ["a=1", "b=2"] } });
    expect(result.headers["set-cookie"]).toEqual(["a=1", "b=2"]);
  });

  it("is branded with Symbol.for so another copy of core recognizes it", () => {
    expect(Object.getOwnPropertySymbols(reply({ status: 200 }))).toEqual([Symbol.for("egide.reply")]);
  });

  it("cannot be changed after validation", () => {
    const headers: Record<string, string> = { Location: "/a" };
    const result = reply({ status: 201, headers });
    headers["Content-Length"] = "0";
    expect(result.headers).toEqual({ Location: "/a" });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.headers)).toBe(true);
  });

  it.each([[199], [600], [100], [302.5], [Number.NaN], ["200"]])("refuses the status %j", (status) => {
    expect(() => reply({ status: status as number })).toThrow("egide: reply status must be an integer from 200 to 599");
  });

  it.each([[200], [599], [301]])("accepts the status %j", (status) => {
    expect(reply({ status }).status).toBe(status);
  });

  it.each([[204], [205], [304]])("refuses a body with status %j", (status) => {
    expect(() => reply({ status, body: {} })).toThrow(`egide: reply status ${String(status)} cannot have a body`);
  });

  it.each([["Content-Length"], ["content-type"], ["TRANSFER-ENCODING"]])("refuses the %s header", (name) => {
    expect(() => reply({ status: 200, headers: { [name]: "x" } })).toThrow(
      `egide: reply cannot set the ${name.toLowerCase()} header`,
    );
  });

  it.each(["Trailer", "Connection", "Keep-Alive", "Upgrade"])("refuses the %s header", (name) => {
    expect(() => reply({ status: 200, headers: { [name]: "x" } })).toThrow(
      `egide: reply cannot set the ${name.toLowerCase()} header`,
    );
  });

  it("refuses a header set twice with different cases", () => {
    expect(() => reply({ status: 200, headers: { Location: "/a", location: "/b" } })).toThrow(
      "egide: reply header location is set twice",
    );
  });

  it.each([["bad name"], ["x-a\r\nx-b"], [""]])("refuses the header name %j", (name) => {
    expect(() => reply({ status: 200, headers: { [name]: "x" } })).toThrow(
      "egide: reply header name is not a valid HTTP token",
    );
  });

  it.each([["a\r\nSet-Cookie: x=1"], ["a\nb"], ["a\u0000"], ["\u0100"]])("refuses the header value %j", (value) => {
    const run = (): unknown => reply({ status: 200, headers: { "x-test": value } });
    expect(run).toThrow("egide: reply header x-test has an invalid character");
    expect(run).not.toThrow("Set-Cookie");
    expect(() => reply({ status: 200, headers: { "set-cookie": ["a=1", value] } })).toThrow(
      "egide: reply header set-cookie has an invalid character",
    );
  });

  it("accepts tabs and Latin-1 characters in header values", () => {
    expect(reply({ status: 200, headers: { "x-test": "a\tb\u00e9" } }).headers["x-test"]).toBe("a\tb\u00e9");
  });

  it.each([[null], [[]], ["x-a: 1"], [new Map([["x-a", "1"]])]])("refuses %j as headers", (headers) => {
    expect(() => reply({ status: 200, headers: headers as unknown as Record<string, string> })).toThrow(
      "egide: reply headers must be a plain object",
    );
  });

  it("treats an own __proto__ key as a plain header name", () => {
    const polluting = JSON.parse('{"__proto__": {"content-length": "0"}}') as Record<string, string>;
    expect(() => reply({ status: 200, headers: polluting })).toThrow(
      "egide: reply header __proto__ must be a string or an array of strings",
    );
    const headers = reply({ status: 200, headers: JSON.parse('{"__proto__": "x"}') as Record<string, string> }).headers;
    expect(Object.getPrototypeOf(headers)).toBeNull();
    expect(Object.entries(headers)).toEqual([["__proto__", "x"]]);
    expect(headers["content-length"]).toBeUndefined();
  });

  it("accepts headers with a null prototype", () => {
    const headers = Object.assign(Object.create(null) as Record<string, string>, { Location: "/a" });
    expect(reply({ status: 201, headers }).headers).toEqual({ Location: "/a" });
  });

  it.each([[1], [["a", 1]], [null]])("refuses the header value type %j", (value) => {
    expect(() => reply({ status: 200, headers: { "x-test": value as unknown as string } })).toThrow(
      "egide: reply header x-test must be a string or an array of strings",
    );
  });
});

describe("notFound", () => {
  it("is a branded not found result", () => {
    expect(notFound()).toMatchObject({ kind: "notFound" });
    expect(readReply(notFound())).toBe(notFound());
  });
});

describe("readReply", () => {
  it.each([[null], [undefined], ["reply"], [42], [{ kind: "reply", status: 200 }], [[]]])(
    "returns undefined without the brand for %j",
    (value) => {
      expect(readReply(value)).toBeUndefined();
    },
  );

  it("returns a frozen copy, not the object it was given", () => {
    const original = reply({ status: 201, headers: { Location: "/a" }, body: { id: "1" } });
    const copy = readReply(original);
    expect(copy).not.toBe(original);
    expect(copy).toEqual(original);
    expect(Object.isFrozen(copy)).toBe(true);
  });

  it("accepts a valid reply built by another copy of core", () => {
    expect(readReply({ [brand]: true, kind: "reply", status: 202, headers: { "x-a": "1" }, body: [1] })).toMatchObject({
      kind: "reply",
      status: 202,
      headers: { "x-a": "1" },
      body: [1],
    });
    expect(readReply({ [brand]: true, kind: "notFound" })).toBe(notFound());
  });

  it("validates every field read from a forged branded object", () => {
    const forged = { [brand]: true, kind: "reply", status: 200, headers: { "Content-Length": "0" } };
    expect(() => readReply(forged)).toThrow("egide: reply cannot set the content-length header");
    expect(() => readReply({ [brand]: true, kind: "reply", status: 302.5, headers: {} })).toThrow(
      "egide: reply status must be an integer from 200 to 599",
    );
    expect(() => readReply({ [brand]: true, kind: "reply", status: 204, headers: {}, body: "x" })).toThrow(
      "egide: reply status 204 cannot have a body",
    );
    expect(() => readReply({ [brand]: true, kind: "reply", status: 200, headers: { "x-a": "a\r\nb" } })).toThrow(
      "egide: reply header x-a has an invalid character",
    );
    expect(() => readReply({ [brand]: true, kind: "reply", status: 200 })).toThrow(
      "egide: reply headers must be a plain object",
    );
  });

  it.each([
    [{ [brand]: true, kind: "other" }],
    [{ [brand]: "yes", kind: "reply", status: 200, headers: {} }],
    [{ [brand]: false, kind: "notFound" }],
    [{ [brand]: null }],
  ])("throws on a branded object with an invalid shape", (value) => {
    expect(() => readReply(value)).toThrow("egide: handler returned an invalid reply");
  });

  it("reads each field once, so a getter cannot change it after validation", () => {
    let reads = 0;
    const forged = {
      [brand]: true,
      kind: "reply",
      get status() {
        reads += 1;
        return reads === 1 ? 200 : 999;
      },
      headers: {},
    };
    expect(readReply(forged)).toMatchObject({ status: 200 });
    expect(reads).toBe(1);
  });

  it("reads each header array item once, in reply() and readReply()", () => {
    const fromReply = shiftingArray(["a=1", "b=2"]);
    const built = reply({ status: 200, headers: { "set-cookie": fromReply.array } });
    expect(built.headers["set-cookie"]).toEqual(["a=1", "b=2"]);
    expect(Object.isFrozen(built.headers["set-cookie"])).toBe(true);
    expect(fromReply.reads()).toBe(2);

    const fromForged = shiftingArray(["a=1"]);
    const read = readReply({ [brand]: true, kind: "reply", status: 200, headers: { "set-cookie": fromForged.array } });
    expect(read).toMatchObject({ headers: { "set-cookie": ["a=1"] } });
    expect(fromForged.reads()).toBe(1);
  });
});
