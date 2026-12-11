import { isIP } from "node:net";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ipRateKey, parseTrustProxy, resolveClientIp } from "../src/ip.js";

const none = parseTrustProxy(false);

describe("parseTrustProxy", () => {
  it("treats false and 0 as no proxy", () => {
    expect(parseTrustProxy(false)).toEqual({ kind: "none" });
    expect(parseTrustProxy(0)).toEqual({ kind: "none" });
  });

  it("accepts a hop count", () => {
    expect(parseTrustProxy(2)).toEqual({ kind: "hops", hops: 2 });
  });

  it("accepts addresses and CIDR ranges", () => {
    const trust = parseTrustProxy(["10.0.0.0/8", "192.0.2.1", "2001:db8::/32", "::1", "::ffff:198.51.100.1"]);
    expect(trust.kind).toBe("list");
  });

  it.each([[undefined], [true], [null], [-1], [1.5], [Number.NaN], [Infinity], ["10.0.0.1"], [{}]])(
    "rejects %j",
    (value) => {
      expect(() => parseTrustProxy(value)).toThrow(
        "egide: trustProxy is required and must be false, a non-negative integer or an array of IP addresses or CIDR ranges",
      );
    },
  );

  it.each([[[42]], [["nope"]], [[""]], [["10.0.0.1:80"]], [["10.0.0.0/8/1"]], [["[::1]"]]])(
    "rejects the list entry in %j",
    (value) => {
      expect(() => parseTrustProxy(value)).toThrow("egide: trustProxy[0] is not an IP address or CIDR range");
    },
  );

  it.each([[["10.0.0.0/33"]], [["10.0.0.0/"]], [["10.0.0.0/x"]], [["10.0.0.0/-1"]], [["::/129"]], [["::/1e2"]], [["::ffff:10.0.0.0/129"]]])(
    "rejects the CIDR prefix in %j",
    (value) => {
      expect(() => parseTrustProxy(value)).toThrow("egide: trustProxy[0] has an invalid CIDR prefix");
    },
  );

  it.each([[["::/0"]], [["::/80"]], [["::ffff:0:0/96"]], [["::ffff:10.0.0.0/95"]], [["10.0.0.1", "::/64"]]])(
    "refuses the IPv6 range covering IPv4-mapped addresses in %j",
    (value) => {
      expect(() => parseTrustProxy(value)).toThrow(
        `egide: trustProxy[${String(value.length - 1)}] covers IPv4-mapped addresses (::ffff:0:0/96); list IPv4 ranges explicitly`,
      );
    },
  );

  it("does not trust IPv4 clients through an IPv6 range", () => {
    const trust = parseTrustProxy(["2001:db8::/32", "::1/128", "::/127"]);
    expect(resolveClientIp("10.0.0.1", "198.51.100.1", trust)).toBe("10.0.0.1");
    expect(resolveClientIp("2001:db8::1", "198.51.100.1", trust)).toBe("198.51.100.1");
  });

  it("turns an IPv4-mapped range into the matching IPv4 range", () => {
    const trust = parseTrustProxy(["::ffff:10.0.0.0/104"]);
    expect(resolveClientIp("10.1.2.3", "198.51.100.1", trust)).toBe("198.51.100.1");
    expect(resolveClientIp("11.1.2.3", "198.51.100.1", trust)).toBe("11.1.2.3");
  });

  it("names the index of the invalid entry", () => {
    expect(() => parseTrustProxy(["10.0.0.1", "bad"])).toThrow("egide: trustProxy[1] ");
  });
});

describe("resolveClientIp", () => {
  describe("with trustProxy false", () => {
    it("returns the socket address and ignores X-Forwarded-For", () => {
      expect(resolveClientIp("203.0.113.7", "198.51.100.1", none)).toBe("203.0.113.7");
    });

    it("turns an IPv4-mapped socket address into IPv4", () => {
      expect(resolveClientIp("::ffff:203.0.113.7", undefined, none)).toBe("203.0.113.7");
      expect(resolveClientIp("0:0:0:0:0:FFFF:cb00:7107", undefined, none)).toBe("203.0.113.7");
    });

    it("lowercases IPv6 and drops the zone", () => {
      expect(resolveClientIp("FE80::1%eth0", undefined, none)).toBe("fe80::1");
    });

    it("returns undefined when the socket address is missing or invalid", () => {
      expect(resolveClientIp(undefined, "198.51.100.1", none)).toBeUndefined();
      expect(resolveClientIp("not-an-ip", "198.51.100.1", parseTrustProxy(1))).toBeUndefined();
    });
  });

  describe("with a hop count", () => {
    const socket = "10.0.0.1";

    it("returns the n-th address from the right", () => {
      expect(resolveClientIp(socket, "198.51.100.1, 198.51.100.2", parseTrustProxy(1))).toBe("198.51.100.2");
      expect(resolveClientIp(socket, "198.51.100.1, 198.51.100.2", parseTrustProxy(2))).toBe("198.51.100.1");
    });

    it("stops at the leftmost address when the header is shorter than the hop count", () => {
      expect(resolveClientIp(socket, "198.51.100.1, 198.51.100.2", parseTrustProxy(5))).toBe("198.51.100.1");
    });

    it("returns the socket address without the header", () => {
      expect(resolveClientIp(socket, undefined, parseTrustProxy(1))).toBe(socket);
    });

    it("reads repeated header values in order", () => {
      expect(resolveClientIp(socket, ["198.51.100.1", "198.51.100.2, 198.51.100.3"], parseTrustProxy(3))).toBe(
        "198.51.100.1",
      );
    });

    it("normalizes forwarded addresses", () => {
      expect(resolveClientIp(socket, " ::FFFF:198.51.100.9 ", parseTrustProxy(1))).toBe("198.51.100.9");
    });

    it("strips the port of a.b.c.d:port and [v6]:port entries", () => {
      expect(resolveClientIp(socket, "203.0.113.5:4711", parseTrustProxy(1))).toBe("203.0.113.5");
      expect(resolveClientIp(socket, "[2001:DB8::5]:65535", parseTrustProxy(1))).toBe("2001:db8::5");
      expect(resolveClientIp(socket, "[::ffff:203.0.113.5]:1", parseTrustProxy(1))).toBe("203.0.113.5");
    });

    it.each([
      ["garbage"],
      [""],
      ["[2001:db8::1]"],
      ["unknown"],
      ["198.51.100.1 198.51.100.2"],
      ["198.51.100.1:0"],
      ["198.51.100.1:65536"],
      ["198.51.100.1:080"],
      ["198.51.100.1:"],
      ["198.51.100.1:80:80"],
      ["198.51.100.300:80"],
      ["[2001:db8::1]:"],
      ["[198.51.100.1]:80"],
      ["[2001:db8::1%eth0]:80"],
      ["[2001:db8::1] :80"],
    ])(
      "never trusts the malformed entry %j",
      (entry) => {
        expect(resolveClientIp(socket, `198.51.100.1, ${entry}`, parseTrustProxy(2))).toBe(socket);
        expect(resolveClientIp(socket, `${entry}, 198.51.100.2`, parseTrustProxy(2))).toBe("198.51.100.2");
      },
    );
  });

  describe("with a list of trusted proxies", () => {
    const trust = parseTrustProxy(["10.0.0.0/8", "2001:db8::/32"]);

    it("skips trusted addresses from the right", () => {
      expect(resolveClientIp("10.0.0.1", "198.51.100.1, 10.0.0.3, 10.0.0.2", trust)).toBe("198.51.100.1");
    });

    it("stops at the first untrusted address", () => {
      expect(resolveClientIp("10.0.0.1", "198.51.100.1, 198.51.100.2, 10.0.0.2", trust)).toBe("198.51.100.2");
    });

    it("ignores the header when the socket address is not trusted", () => {
      expect(resolveClientIp("198.51.100.9", "198.51.100.1", trust)).toBe("198.51.100.9");
    });

    it("matches IPv6 ranges and IPv4-mapped socket addresses", () => {
      expect(resolveClientIp("2001:db8::5", "198.51.100.1", trust)).toBe("198.51.100.1");
      expect(resolveClientIp("::ffff:10.1.2.3", "198.51.100.1", trust)).toBe("198.51.100.1");
    });

    it("returns the last trusted address when every entry is trusted", () => {
      expect(resolveClientIp("10.0.0.1", "10.0.0.3, 10.0.0.2", trust)).toBe("10.0.0.3");
    });

    it("never trusts a malformed entry", () => {
      expect(resolveClientIp("10.0.0.1", "198.51.100.1, 10.0.0.300", trust)).toBe("10.0.0.1");
    });
  });

  describe("properties", () => {
    const trustedProxy = fc.ipV4().map((ip) => `10.${ip.split(".").slice(1).join(".")}`);
    const ipArbitrary = fc.oneof(fc.ipV4(), fc.ipV6());
    const entryArbitrary = fc.oneof(fc.ipV4(), fc.ipV6(), fc.ipV4Extended(), fc.string());
    const headerArbitrary = fc.option(
      fc.oneof(
        fc.array(entryArbitrary).map((entries) => entries.join(",")),
        fc.array(fc.array(entryArbitrary).map((entries) => entries.join(", "))),
        fc.string(),
      ),
      { nil: undefined },
    );
    const trustArbitrary = fc.oneof(
      fc.constant<false>(false),
      fc.nat({ max: 20 }),
      fc.array(fc.oneof(ipArbitrary, fc.ipV4().map((ip) => `${ip}/${String(ip.length % 33)}`))),
    );

    it("ignores any X-Forwarded-For value when trustProxy is false", () => {
      fc.assert(
        fc.property(ipArbitrary, headerArbitrary, (socket, header) => {
          expect(resolveClientIp(socket, header, none)).toBe(resolveClientIp(socket, undefined, none));
        }),
      );
    });

    it("always returns a valid IP for a valid socket address", () => {
      fc.assert(
        fc.property(ipArbitrary, headerArbitrary, trustArbitrary, (socket, header, trustProxy) => {
          const client = resolveClientIp(socket, header, parseTrustProxy(trustProxy));
          expect(client).toBeDefined();
          expect(isIP(client ?? "")).not.toBe(0);
        }),
      );
    });

    it("returns the client in front of the trusted proxies, whatever the client prepends", () => {
      const trust = parseTrustProxy(["10.0.0.0/8"]);
      fc.assert(
        fc.property(
          ipArbitrary,
          fc.array(trustedProxy, { minLength: 1, maxLength: 5 }),
          fc.array(entryArbitrary),
          (client, proxies, forged) => {
            const normalizedClient = resolveClientIp(client, undefined, none) ?? "";
            fc.pre(!normalizedClient.startsWith("10."));
            const [socket = "", ...inner] = proxies;
            expect(resolveClientIp(socket, [...forged, client, ...inner].join(","), trust)).toBe(normalizedClient);
          },
        ),
      );
    });

    it("is not changed by entries a client prepends in front of n proxies", () => {
      fc.assert(
        fc.property(
          ipArbitrary,
          fc.array(ipArbitrary, { minLength: 1, maxLength: 5 }),
          fc.array(entryArbitrary),
          (socket, appended, forged) => {
            const trust = parseTrustProxy(appended.length);
            const expected = resolveClientIp(socket, appended.join(","), trust);
            expect(resolveClientIp(socket, [...forged, ...appended].join(","), trust)).toBe(expected);
          },
        ),
      );
    });
  });
});

describe("ipRateKey", () => {
  it("keeps IPv4 as is", () => {
    expect(ipRateKey("203.0.113.7")).toBe("203.0.113.7");
    expect(ipRateKey("::ffff:203.0.113.7")).toBe("203.0.113.7");
  });

  it.each([
    ["2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"],
    ["2001:DB8:1:2::ffff", "2001:db8:1:2::/64"],
    ["2001:0db8::1", "2001:db8:0:0::/64"],
    ["::1", "0:0:0:0::/64"],
    ["::", "0:0:0:0::/64"],
    ["64:ff9b::198.51.100.1", "64:ff9b:0:0::/64"],
    ["fe80::1%eth0", "fe80:0:0:0::/64"],
  ])("groups %s by /64", (ip, expected) => {
    expect(ipRateKey(ip)).toBe(expected);
  });

  it("gives the same key to every address of a /64, and different keys to different /64", () => {
    const groups = fc.array(fc.integer({ min: 0, max: 0xffff }), { minLength: 4, maxLength: 4 });
    const toIp = (high: number[], low: number[]): string => [...high, ...low].map((group) => group.toString(16)).join(":");
    fc.assert(
      fc.property(groups, groups, groups, groups, (network, otherNetwork, host, otherHost) => {
        // Skip ::ffff:0:0/96, which is IPv4 and keyed per address.
        fc.pre(!network.every((group) => group === 0));
        expect(ipRateKey(toIp(network, host))).toBe(ipRateKey(toIp(network, otherHost)));
        if (network.join() !== otherNetwork.join() && !otherNetwork.every((group) => group === 0)) {
          expect(ipRateKey(toIp(network, host))).not.toBe(ipRateKey(toIp(otherNetwork, host)));
        }
      }),
    );
  });

  it("rejects a value that is not an IP address", () => {
    expect(() => ipRateKey("example.com")).toThrow("egide: ipRateKey needs a valid IP address");
  });
});
