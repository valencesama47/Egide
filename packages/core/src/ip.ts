import { BlockList, isIP } from "node:net";

/** `false`: socket address only. Number: proxy hops in front of the app. Array: proxy addresses or CIDR ranges. */
export type TrustProxy = false | number | readonly string[];

export type ProxyTrust =
  | { readonly kind: "none" }
  | { readonly kind: "hops"; readonly hops: number }
  | { readonly kind: "list"; readonly list: BlockList };

const TRUST_PROXY_ERROR =
  "egide: trustProxy is required and must be false, a non-negative integer or an array of IP addresses or CIDR ranges";

const PREFIX_PATTERN = /^\d{1,3}$/;

const IPV4_WITH_PORT_PATTERN = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/;

const IPV6_WITH_PORT_PATTERN = /^\[([0-9A-Fa-f:.]+)\]:(\d{1,5})$/;

const PORT_PATTERN = /^[1-9]\d{0,4}$/;

const IPV4_MAPPED_PREFIX = [0, 0, 0, 0, 0, 0xffff] as const;

export function parseTrustProxy(value: unknown): ProxyTrust {
  if (value === false || value === 0) {
    return { kind: "none" };
  }
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) {
    return { kind: "hops", hops: value };
  }
  if (Array.isArray(value)) {
    const list = new BlockList();
    value.forEach((entry: unknown, index) => {
      addTrustedEntry(list, entry, index);
    });
    return { kind: "list", list };
  }
  throw new Error(TRUST_PROXY_ERROR);
}

function addTrustedEntry(list: BlockList, entry: unknown, index: number): void {
  const [rawAddress = "", prefixText, extra] = typeof entry === "string" ? entry.split("/") : [];
  const address = normalizeIp(rawAddress);
  if (address === undefined || extra !== undefined) {
    throw new Error(`egide: trustProxy[${String(index)}] is not an IP address or CIDR range`);
  }
  const family = isIP(address);
  if (prefixText === undefined) {
    list.addAddress(address, family === 4 ? "ipv4" : "ipv6");
    return;
  }
  const writtenAsIpv6 = isIP(rawAddress.trim()) === 6;
  const prefix = PREFIX_PATTERN.test(prefixText) ? Number(prefixText) : Number.NaN;
  if (!(prefix <= (writtenAsIpv6 ? 128 : 32))) {
    throw new Error(`egide: trustProxy[${String(index)}] has an invalid CIDR prefix`);
  }
  if (family === 4) {
    // "::ffff:a.b.c.d/n" was normalized to IPv4 above, so its prefix moves to the IPv4 bits. A prefix
    // of 96 or less would be every IPv4 address, which has to be written as 0.0.0.0/0 on purpose.
    if (writtenAsIpv6 && prefix <= 96) {
      throw mappedRangeError(index);
    }
    list.addSubnet(address, writtenAsIpv6 ? prefix - 96 : prefix, "ipv4");
    return;
  }
  // BlockList applies IPv6 ranges that contain ::ffff:0:0/96 to IPv4 addresses too, so "::/0"
  // would silently trust every IPv4 client.
  if (prefix <= 96 && sharesPrefix(expandIpv6(address), IPV4_MAPPED_PREFIX, prefix)) {
    throw mappedRangeError(index);
  }
  list.addSubnet(address, prefix, "ipv6");
}

function mappedRangeError(index: number): Error {
  return new Error(
    `egide: trustProxy[${String(index)}] covers IPv4-mapped addresses (::ffff:0:0/96); list IPv4 ranges explicitly`,
  );
}

function sharesPrefix(groups: readonly number[], reference: readonly number[], bits: number): boolean {
  for (let bit = 0; bit < bits; bit += 1) {
    const mask = 0x8000 >> bit % 16;
    const group = Math.floor(bit / 16);
    if (((groups[group] ?? 0) & mask) !== ((reference[group] ?? 0) & mask)) {
      return false;
    }
  }
  return true;
}

/**
 * Returns the client IP, or undefined when the socket address is unknown.
 * `forwardedFor` is the raw X-Forwarded-For header value: it is read only through trusted hops,
 * and a malformed entry stops the walk, so it is never trusted nor returned.
 */
export function resolveClientIp(
  remoteAddress: string | undefined,
  forwardedFor: string | readonly string[] | undefined,
  trust: ProxyTrust,
): string | undefined {
  let client = remoteAddress === undefined ? undefined : normalizeIp(remoteAddress);
  if (client === undefined || trust.kind === "none" || forwardedFor === undefined) {
    return client;
  }
  const entries = (typeof forwardedFor === "string" ? forwardedFor : forwardedFor.join(",")).split(",");
  for (let hop = 0; hop < entries.length && isTrustedHop(trust, client, hop); hop += 1) {
    const next = parseForwardedEntry(entries[entries.length - 1 - hop] ?? "");
    if (next === undefined) {
      break;
    }
    client = next;
  }
  return client;
}

/** Some proxies append the client port: "a.b.c.d:port" and "[v6]:port" are accepted, nothing looser. */
function parseForwardedEntry(raw: string): string | undefined {
  const entry = raw.trim();
  const withPort = IPV4_WITH_PORT_PATTERN.exec(entry) ?? IPV6_WITH_PORT_PATTERN.exec(entry);
  if (withPort === null) {
    return normalizeIp(entry);
  }
  const [, host = "", port = ""] = withPort;
  const bracketed = entry.startsWith("[");
  if (!PORT_PATTERN.test(port) || Number(port) > 65_535 || isIP(host) !== (bracketed ? 6 : 4)) {
    return undefined;
  }
  return normalizeIp(host);
}

function isTrustedHop(trust: Exclude<ProxyTrust, { kind: "none" }>, address: string, hop: number): boolean {
  return trust.kind === "hops"
    ? hop < trust.hops
    : trust.list.check(address, isIP(address) === 4 ? "ipv4" : "ipv6");
}

/**
 * Rate limit key for a client IP: IPv4 as is, IPv6 grouped by /64, since one host usually owns a whole /64.
 * Known limit: NAT64 (64:ff9b::/96) and IPv4-compatible (::a.b.c.d) addresses embed an IPv4 client in the
 * low bits, so all clients behind one of these prefixes share a single key.
 */
export function ipRateKey(ip: string): string {
  const address = normalizeIp(ip);
  if (address === undefined) {
    throw new Error("egide: ipRateKey needs a valid IP address");
  }
  if (isIP(address) === 4) {
    return address;
  }
  const network = expandIpv6(address)
    .slice(0, 4)
    .map((group) => group.toString(16));
  return `${network.join(":")}::/64`;
}

/** Trims, drops an IPv6 zone and turns IPv4-mapped IPv6 into IPv4. Undefined when not an IP address. */
function normalizeIp(raw: string): string | undefined {
  const candidate = raw.trim();
  const family = isIP(candidate);
  if (family === 4) {
    return candidate;
  }
  if (family !== 6) {
    return undefined;
  }
  const address = candidate.split("%", 1)[0]?.toLowerCase() ?? "";
  const groups = expandIpv6(address);
  const mapped = IPV4_MAPPED_PREFIX.every((group, index) => groups[index] === group);
  return mapped ? groupsToIpv4(groups[6] ?? 0, groups[7] ?? 0) : address;
}

function groupsToIpv4(high: number, low: number): string {
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
}

/** Eight 16-bit groups of an address already accepted by isIP() as IPv6, without zone. */
function expandIpv6(address: string): number[] {
  const lastColon = address.lastIndexOf(":");
  const tail = address.slice(lastColon + 1);
  const hex = tail.includes(".") ? `${address.slice(0, lastColon + 1)}${ipv4ToGroups(tail)}` : address;
  const [head = "", rest] = hex.split("::");
  const parse = (part: string): number[] => (part === "" ? [] : part.split(":").map((group) => parseInt(group, 16)));
  const left = parse(head);
  if (rest === undefined) {
    return left;
  }
  const right = parse(rest);
  return [...left, ...Array<number>(8 - left.length - right.length).fill(0), ...right];
}

function ipv4ToGroups(ipv4: string): string {
  const [a = 0, b = 0, c = 0, d = 0] = ipv4.split(".").map(Number);
  return `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
}
