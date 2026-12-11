import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { secret } from "../src/secret.js";

describe("secret", () => {
  const schema = z.strictObject({ password: secret(z.string().min(8)) });

  it("keeps the parsed value behind reveal()", () => {
    const { password } = schema.parse({ password: "correct horse" });
    expect(password.reveal()).toBe("correct horse");
  });

  it("prints [secret] wherever the value is converted", () => {
    const { password } = schema.parse({ password: "correct horse" });
    expect(JSON.stringify({ password })).toBe('{"password":"[secret]"}');
    expect(String(password)).toBe("[secret]");
    // eslint-disable-next-line @typescript-eslint/restrict-template-expressions -- template conversion is what is tested
    expect(`${password}`).toBe("[secret]");
    expect(password.toString()).toBe("[secret]");
    expect(inspect(password)).toBe("[secret]");
    expect(inspect({ password }, { showHidden: true, depth: 5 })).not.toContain("correct horse");
    expect(Object.keys(password)).toEqual([]);
  });

  it("keeps the inner schema rules", () => {
    const result = schema.safeParse({ password: "short" });
    expect(result.success).toBe(false);
  });

  it("does not leak the value in Zod errors of sibling fields", () => {
    const result = z.strictObject({ password: secret(z.string()), age: z.number() }).safeParse({ password: "p4ss", age: "x" });
    expect(JSON.stringify(result.error?.issues)).not.toContain("p4ss");
  });

  it("wraps non-string outputs", () => {
    const pin = secret(z.coerce.number().int()).parse("1234");
    expect(pin.reveal()).toBe(1234);
    expect(pin.toJSON()).toBe("[secret]");
  });
});
