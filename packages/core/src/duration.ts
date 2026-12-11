const DURATION_PATTERN = /^(\d+)(s|m|h)$/;

const UNIT_MS = { s: 1_000, m: 60_000, h: 3_600_000 } as const;

/** Converts a Duration such as "30s", "1m" or "2h" to milliseconds. `name` only appears in the error message. */
export function parseDuration(value: unknown, name: string): number {
  const match = typeof value === "string" ? DURATION_PATTERN.exec(value) : null;
  const amount = Number(match?.[1]);
  const unit = match?.[2] as keyof typeof UNIT_MS | undefined;
  const ms = unit === undefined ? Number.NaN : amount * UNIT_MS[unit];
  if (!Number.isSafeInteger(ms) || ms <= 0) {
    throw new Error(`egide: ${name} must be a duration greater than 0, such as "30s", "1m" or "2h"`);
  }
  return ms;
}
