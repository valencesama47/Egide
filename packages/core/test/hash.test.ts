import { describe, expect, it } from "vitest";
import { hashActor, hashIp } from "../src/hash.js";

const hashKey = "0123456789abcdef0123456789abcdef";

describe("hashActor and hashIp", () => {
  // Reference values computed with `openssl dgst -sha256 -hmac`, truncated to 32 hex characters.
  it("returns the HMAC-SHA256 of the prefixed value, truncated to 32 hex characters", () => {
    expect(hashActor(hashKey, "user-1")).toBe("9bd910f9b65ebd4114072333d5b4d27f");
    expect(hashIp(hashKey, "203.0.113.7")).toBe("e01c4eeb03c058165d49564dcaf561cf");
  });

  it("separates actor and IP hashes of the same value", () => {
    expect(hashActor(hashKey, "203.0.113.7")).not.toBe(hashIp(hashKey, "203.0.113.7"));
  });

  it("depends on the key", () => {
    expect(hashActor(`${hashKey}x`, "user-1")).not.toBe(hashActor(hashKey, "user-1"));
  });
});
