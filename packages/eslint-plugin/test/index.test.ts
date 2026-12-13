import { readFileSync } from "node:fs";
import { ESLint, Linter } from "eslint";
import { describe, expect, it } from "vitest";
import plugin from "../src/index.js";

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  name: string;
  version: string;
};
const CODE = 'import express from "express";\nexpress().get("/debug", handler);\n';

describe("@egide-js/eslint-plugin", () => {
  it("takes meta.name and meta.version from package.json", () => {
    expect(plugin.meta).toEqual({ name: manifest.name, version: manifest.version });
  });

  it("reports an unguarded route as an error with the recommended config", async () => {
    const eslint = new ESLint({ overrideConfigFile: true, overrideConfig: [plugin.configs.recommended] });
    const [result] = await eslint.lintText(CODE, { filePath: "app.js" });
    expect(result?.messages).toMatchObject([{ ruleId: "egide/no-unguarded-route", severity: 2, line: 2 }]);
  });

  it("takes options on top of the recommended config", async () => {
    const options: Linter.Config = { rules: { "egide/no-unguarded-route": ["error", { allow: ["GET /debug"] }] } };
    const eslint = new ESLint({ overrideConfigFile: true, overrideConfig: [plugin.configs.recommended, options] });
    const [result] = await eslint.lintText(CODE, { filePath: "app.js" });
    expect(result?.messages).toEqual([]);
  });
});

describe("options of no-unguarded-route", () => {
  const lint = (options: unknown): Linter.LintMessage[] =>
    new Linter().verify(CODE, [
      plugin.configs.recommended,
      { rules: { "egide/no-unguarded-route": ["error", options] } },
    ]);

  it.each([
    [{}],
    [{ allow: [] }],
    [{ allow: ["GET /", "M-SEARCH /a/:id/b.json/", "/docs/*", "/a/b//*"] }],
  ])("accepts %j", (options) => {
    expect(lint(options)).toHaveLength(1);
  });

  it.each([
    ["GET /debug"],
    [{ allow: "GET /debug" }],
    [{ allow: [1] }],
    [{ allowUnguarded: [] }],
    [{ allow: ["/debug"] }],
  ])("refuses %j", (options) => {
    expect(() => lint(options)).toThrow("egide/no-unguarded-route");
  });
});
