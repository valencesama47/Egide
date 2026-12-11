import { readFileSync } from "node:fs";
import type { ESLint } from "eslint";

// Read at runtime rather than imported: JSON import attributes would put
// package.json outside rootDir, and the file sits one level up from both src/ and dist/.
const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  name: string;
  version: string;
};

// Rules land in 0.1 (no-unguarded-route).
const plugin = {
  meta: { name: manifest.name, version: manifest.version },
  rules: {},
} satisfies ESLint.Plugin;

export default plugin;
