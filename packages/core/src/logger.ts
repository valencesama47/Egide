import type { Incident } from "./types.js";
import { createWarning } from "./warning.js";

/**
 * One input.invalid issue. `path` only holds keys declared in the route schema and array indexes,
 * never client-sent key names, except a path the application sets itself in a refine or superRefine
 * (`ctx.addIssue({ path })`).
 */
export interface InputIssue {
  path: readonly (string | number)[];
  code: string;
}

/** Extra fields an input.invalid incident carries; unknown keys are only counted, since their names are client data. */
export interface InputIssueDetails {
  issues?: readonly InputIssue[];
  /** Number of issues before `issues` was cut down to its first entries. Ignored without `issues`. */
  issueCount?: number;
  unknownKeys?: number;
}

/** Unless noted, `route` is a route pattern such as "GET /accounts/:id", never the raw request URL. */
export type LogEvent =
  | ({ type: "incident" } & Incident & InputIssueDetails)
  | { type: "store.unavailable"; at: string }
  /**
   * A request refused because the app holds unguarded code. `route` lists all of it, separated by
   * ", ", and says that it was added after install().
   */
  | { type: "egide.unguarded_route"; at: string; route: string }
  | { type: "egide.body_already_parsed"; at: string; route: string }
  | { type: "internal.error"; at: string; route: string; stage: "identify" | "input" | "who" | "handler" | "mapError" | "pipeline"; error: unknown }
  /** An error raised outside guarded routes, such as in a middleware of the app. No route pattern is known there. */
  | { type: "app.error"; at: string; error: unknown };

export type LogWriter = (event: LogEvent) => void;

const MAX_LOGGED_ISSUES = 10;

const ERROR_NAME_PATTERN = /^[A-Za-z_$][\w$]{0,63}$/;

// Unlike instanceof, Error.isError also recognizes errors from another realm (node:vm, some worker
// setups). Every supported Node version has it, but the es2024 lib does not type it yet.
const isError = (Error as ErrorConstructor & { isError: (value: unknown) => value is Error }).isError;

/**
 * Default `log` option: one JSON line per event. Fields are copied from an allowlist so a body, header,
 * query value, token or Zod message can never reach the output, whatever the event object holds.
 */
export function createJsonLogger(write: (line: string) => void = writeStdout): LogWriter {
  return (event) => {
    write(`${JSON.stringify(toLogRecord(event))}\n`);
  };
}

/**
 * For adapters. Wraps the `log` option: a callback that throws or rejects must not turn a handled
 * request into a crash, so the failure becomes a process warning.
 */
export function createSafeLog(log: LogWriter): LogWriter {
  // Typed as returning unknown: an async function passed from JavaScript returns a promise despite the void type.
  const write: (event: LogEvent) => unknown = log;
  // The error may quote the event, so only the fact is reported.
  const warn = createWarning("egide: log threw", "EGIDE_LOG_FAILED");
  return (event) => {
    try {
      const returned = write(event);
      // Any thenable is caught, including a promise from another realm, which instanceof Promise would miss.
      if (isThenable(returned)) {
        Promise.resolve(returned).catch(warn);
      }
    } catch {
      warn();
    }
  };
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    ((typeof value === "object" && value !== null) || typeof value === "function") &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

function writeStdout(line: string): void {
  process.stdout.write(line);
}

function toLogRecord(event: LogEvent): Record<string, unknown> {
  switch (event.type) {
    case "incident":
      return incidentRecord(event);
    case "store.unavailable":
      return { type: event.type, at: event.at };
    case "egide.unguarded_route":
    case "egide.body_already_parsed":
      return { type: event.type, at: event.at, route: event.route };
    case "internal.error":
      // The error message and stack may quote request data; the `log` callback still gets the full error.
      return { type: event.type, at: event.at, route: event.route, stage: event.stage, error: { name: errorName(event.error) } };
    case "app.error":
      return { type: event.type, at: event.at, error: { name: errorName(event.error) } };
  }
}

function incidentRecord(event: Extract<LogEvent, { type: "incident" }>): Record<string, unknown> {
  const record: Record<string, unknown> = {
    type: event.type,
    id: event.id,
    at: event.at,
    route: event.route,
    actorHash: event.actorHash,
    signal: event.signal,
    score: event.score,
    action: event.action,
    mode: event.mode,
  };
  if (event.limit !== undefined) {
    record.limit = event.limit;
  }
  if (event.issues !== undefined) {
    record.issueCount = event.issueCount ?? event.issues.length;
    record.issues = event.issues
      .slice(0, MAX_LOGGED_ISSUES)
      .map((issue) => ({ path: [...issue.path], code: issue.code }));
  }
  if (event.unknownKeys !== undefined) {
    record.unknownKeys = event.unknownKeys;
  }
  return record;
}

// error.name is writable and may be a getter, so it is only printed when it looks like a class name.
function errorName(error: unknown): string {
  try {
    if (!isError(error)) {
      return "NonError";
    }
    const name: unknown = error.name;
    return typeof name === "string" && ERROR_NAME_PATTERN.test(name) ? name : "Error";
  } catch {
    // A throwing getter or proxy trap must not turn logging into a second failure; the log callback still gets the error.
    return "Error";
  }
}
