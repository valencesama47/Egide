import type { LogWriter } from "@egide-js/core/adapter";
import type { Request, Response } from "express";
import { findConflicts } from "./allow-unguarded.js";
import { sendFailure } from "./respond.js";
import { scanApp, UNKNOWN_PATH, type ScanRules } from "./scan.js";

/** Throws one error that lists everything install() refuses on the app. Changes nothing on it. */
export function assertAppIsGuarded(app: object, rules: ScanRules): void {
  const { unguarded, bodyParsers, unused } = scanApp(app, rules);
  const sections = [
    section(
      "not guarded",
      unguarded,
      'Declare routes with egide.guard(). Middleware that passes requests on to guarded routes, such as cors(), needs egide.unguarded(). Otherwise list what is declared on the app itself in allowUnguarded, as "GET /health" or "/static/*", or pass the handler through egide.unguarded(). A sub-app can only be listed, so it needs a path of its own.' +
        (unguarded.some((line) => line.includes(UNKNOWN_PATH)) ? " Update the router package to 2.3 or later to see the unknown paths." : ""),
    ),
    section(
      "body parser in front of guarded routes",
      bodyParsers,
      "Egide parses JSON bodies itself. Remove the parser, or add it to the routes that need it.",
    ),
    section(
      "allowUnguarded entry that covers a guarded route",
      findConflicts(rules.allowed, rules.guarded),
      "The guarded route would not be reached. For a middleware that passes requests on, use egide.unguarded() instead of an entry.",
    ),
    section(
      "allowUnguarded entry that matches nothing on the app",
      unused.map((text) => `"${text}"`),
      "Fix or remove it. The method and path must be written as they are on the app, and nested routers are not searched.",
    ),
  ].filter((text) => text !== "");
  if (sections.length > 0) {
    throw new Error(`egide: install() refused the app\n${sections.join("\n")}`);
  }
}

/**
 * Checks the app again on its first request, for what was added after install(), such as a route on a
 * router mounted before it. Returns false, with a 500 sent, for that request and all later ones when
 * something is not guarded: the code to blame may be anywhere in the app.
 */
export function createFirstRequestCheck(
  app: object,
  rules: ScanRules,
  log: LogWriter,
): (req: Request, res: Response) => boolean {
  let reportRefusal: (() => void) | undefined;
  let checked = false;
  return (req, res) => {
    if (!checked) {
      checked = true;
      reportRefusal = findRefusal(app, rules, log);
    }
    if (reportRefusal === undefined) {
      return true;
    }
    reportRefusal();
    sendFailure(req, res);
    return false;
  };
}

function findRefusal(app: object, rules: ScanRules, log: LogWriter): (() => void) | undefined {
  try {
    const { unguarded, bodyParsers } = scanApp(app, rules);
    const found = [...unguarded, ...bodyParsers];
    if (found.length === 0) {
      return undefined;
    }
    // The scan of install() accepted the rest.
    const route = `${found.join(", ")} (added after install())`;
    return () => {
      log({ type: "egide.unguarded_route", at: new Date().toISOString(), route });
    };
  } catch (error) {
    return () => {
      log({ type: "app.error", at: new Date().toISOString(), error });
    };
  }
}

function section(title: string, found: readonly string[], fix: string): string {
  return found.length === 0 ? "" : `${title}:\n${found.map((line) => `  ${line}\n`).join("")}  ${fix}`;
}
