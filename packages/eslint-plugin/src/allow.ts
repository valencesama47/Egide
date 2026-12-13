import { METHODS } from "node:http";

// The grammar of allowUnguarded in @egide-js/express, so that one array can serve both. It is
// repeated here because the plugin must load in projects where that package is not installed.
const STATIC_SEGMENT = "(?!\\.{1,2}(?:/|$))[A-Za-z0-9._~$&',;=@-]+";
const PARAM_SEGMENT = ":(?!__proto__(?:/|$))[A-Za-z_$][\\w$]*";
const SEGMENT = `(?:${STATIC_SEGMENT}|${PARAM_SEGMENT})`;
const ROUTE = `(?:${METHODS.join("|")}) /(?:${SEGMENT}(?:/${SEGMENT})*/?)?`;
const MOUNT = `(?:/${STATIC_SEGMENT})+/?/\\*`;

const ENTRY = `^(?:${ROUTE}|${MOUNT})$`;

export const ENTRY_SCHEMA: { type: "string"; pattern: string } = { type: "string", pattern: ENTRY };

/** A path as given to Express: "other" for a list or a RegExp, "unknown" when the file does not show it. */
export type Path = { readonly text: string } | "other" | "unknown";

export interface AllowList {
  readonly allowsRoute: (methods: readonly string[], path: Path) => boolean;
  readonly allowsMount: (path: Path) => boolean;
}

export function createAllowList(entries: readonly string[]): AllowList {
  const prefixes = new Set(entries.filter((entry) => entry.startsWith("/")).map((entry) => trimSlashes(entry.slice(0, -"*".length))));
  const routes = new Set(entries.filter((entry) => !entry.startsWith("/")));

  // An unknown path is accepted when an entry could match it: the startup check sees the real one.
  function allowsRoute(methods: readonly string[], path: Path): boolean {
    if (path === "other") {
      return false;
    }
    return methods.every((method) =>
      path === "unknown" ? [...routes].some((entry) => entry.startsWith(`${method} `)) : routes.has(`${method} ${path.text}`),
    );
  }

  function allowsMount(path: Path): boolean {
    return path === "unknown" ? prefixes.size > 0 : path !== "other" && prefixes.has(trimSlashes(path.text));
  }

  return { allowsRoute, allowsMount };
}

export function isEntry(text: string): boolean {
  return new RegExp(ENTRY).test(text);
}

function trimSlashes(path: string): string {
  return path.replace(/\/+$/, "");
}
