export interface Actor {
  id: string;
}

export type Mode = "observe" | "enforce";

export type Signal =
  | "input.invalid"
  | "limit.exceeded"
  | "store.unavailable"
  | "access.denied"
  | "budget.exceeded"
  | "trap.hit";

export type Duration = `${number}${"s" | "m" | "h"}`;

export interface Incident {
  id: string;
  /** ISO 8601 */
  at: string;
  /** Route id: method and pattern, for example "GET /accounts/:id", never the raw URL. */
  route: string;
  actorHash: string;
  signal: Signal;
  /** Which limit was passed, `ipLimit` or the one of the route. Set on limit.exceeded, and on store.unavailable for a route limit. */
  limit?: "ip" | "route";
  score: number;
  action: "log" | "slow" | "reauth" | "isolate" | "block" | "refuse";
  mode: Mode;
}

/** Verdict of one rate-limit check. `retryAfterMs` only matters when `allowed` is false. */
export interface HitResult {
  allowed: boolean;
  /** Milliseconds until a request with the same key would pass. */
  retryAfterMs: number;
}

export interface Store {
  /**
   * Counts one request against a limit of `max` per `windowMs`, with GCRA: the store keeps one
   * timestamp per key, and a refused request leaves it unchanged.
   */
  hit(key: string, max: number, windowMs: number): Promise<HitResult>;
  addScore(actor: string, points: number, halfLifeMs: number, ttlMs: number): Promise<number>;
  getScore(actor: string, halfLifeMs: number): Promise<number>;
  isolate(actor: string, ttlMs: number): Promise<void>;
  isIsolated(actor: string): Promise<boolean>;
}
