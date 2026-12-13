import { readFileSync } from "node:fs";
import type { ESLint, Linter, Rule } from "eslint";
import noUnguardedRoute from "./rules/no-unguarded-route.js";

interface EgidePlugin {
  readonly meta: { readonly name: string; readonly version: string };
  readonly rules: { readonly "no-unguarded-route": Rule.RuleModule };
  readonly configs: { readonly recommended: Linter.Config };
}

// Read at runtime rather than imported: JSON import attributes would put
// package.json outside rootDir, and the file sits one level up from both src/ and dist/.
const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  name: string;
  version: string;
};

const plugins: Record<string, ESLint.Plugin> = {};

const plugin: EgidePlugin = {
  meta: { name: manifest.name, version: manifest.version },
  rules: { "no-unguarded-route": noUnguardedRoute },
  configs: {
    recommended: { name: "egide/recommended", plugins, rules: { "egide/no-unguarded-route": "error" } },
  },
};

// Set afterwards because the config and the plugin refer to each other.
plugins.egide = plugin;

export default plugin;
