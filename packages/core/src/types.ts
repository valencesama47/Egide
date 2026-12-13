export interface Actor {
  id: string;
}

export type Mode = "observe" | "enforce";

export type Signal = "input.invalid" | "limit.exceeded" | "access.denied" | "budget.exceeded" | "trap.hit";

export type Duration = `${number}${"s" | "m" | "h"}`;

export interface Incident {
  id: string;
  /** ISO 8601 */
  at: string;
  /** Route id: method and pattern, for example "GET /accounts/:id", never the raw URL. */
  route: string;
  actorHash: string;
  signal: Signal;
  /** Which limit was passed, `ipLimit` or the one of the route. Only set on limit.exceeded. */
  limit?: "ip" | "route";
  score: number;
  action: "log" | "slow" | "reauth" | "isolate" | "block";
  mode: Mode;
}

export interface Store {
  hit(key: string, windowMs: number): Promise<{ count: number; resetMs: number }>;
  addScore(actor: string, points: number, halfLifeMs: number, ttlMs: number): Promise<number>;
  getScore(actor: string, halfLifeMs: number): Promise<number>;
  isolate(actor: string, ttlMs: number): Promise<void>;
  isIsolated(actor: string): Promise<boolean>;
}
