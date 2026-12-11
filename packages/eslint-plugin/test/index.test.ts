import { readFileSync } from "node:fs";
import { Linter } from "eslint";
import { describe, expect, it } from "vitest";
import plugin from "../src/index.js";

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  name: string;
  version: string;
};

describe("@egide-js/eslint-plugin", () => {
  it("takes meta.name and meta.version from package.json", () => {
    expect(plugin.meta).toEqual({ name: manifest.name, version: manifest.version });
  });

  it("loads in a flat config", () => {
    const linter = new Linter({ configType: "flat" });
    const messages = linter.verify("export const answer = 42;\n", [
      { files: ["**/*.js"], plugins: { egide: plugin } },
    ], "file.js");
    expect(messages).toEqual([]);
  });
});
