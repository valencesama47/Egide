import { createHmac } from "node:crypto";

const HASH_HEX_LENGTH = 32;

function keyedHash(hashKey: string, input: string): string {
  return createHmac("sha256", hashKey).update(input, "utf8").digest("hex").slice(0, HASH_HEX_LENGTH);
}

/** Pseudonymous key for an actor id, so logs and store keys never hold the raw id. */
export function hashActor(hashKey: string, id: string): string {
  return keyedHash(hashKey, `actor:${id}`);
}

/** Pseudonymous key for a client IP or IP rate key. The prefix keeps it apart from actor hashes. */
export function hashIp(hashKey: string, ip: string): string {
  return keyedHash(hashKey, `ip:${ip}`);
}
