import { spawnSync } from "node:child_process";
import { MemoryStore } from "@egide-js/core";
import { createEgide } from "@egide-js/express";
import { describe, expect, it } from "vitest";
import { HASH_KEY } from "./helpers.ts";

const SETUP = `
import { MemoryStore } from "@egide-js/core";
import { createEgide } from "@egide-js/express";
import express from "express";

const app = express();
const create = (options) => createEgide({
  mode: "enforce",
  store: new MemoryStore(),
  hashKey: "${HASH_KEY}",
  trustProxy: false,
  identify: () => null,
  ...options,
});
`;

/** Runs the code in a Node.js process of its own, as a JavaScript project would. */
function run(code: string): { status: number | null; stderr: string } {
  return spawnSync(process.execPath, ["--input-type=module", "--eval", SETUP + code], {
    cwd: new URL("..", import.meta.url),
    encoding: "utf8",
  });
}

describe("a route without who", () => {
  it("does not compile, and throws when declared", () => {
    const egide = createEgide({
      mode: "enforce",
      store: new MemoryStore(),
      hashKey: HASH_KEY,
      trustProxy: false,
      identify: () => null,
    });
    expect(() => {
      // @ts-expect-error who is missing
      egide.guard().get("/accounts", {}, () => []);
    }).toThrow("who is required");
  });

  it("stops a JavaScript app at startup", () => {
    const { status, stderr } = run(`create().guard().get("/accounts", {}, () => []);`);
    expect(status).toBe(1);
    expect(stderr).toContain("GET /accounts: who is required");
  });
});

describe("a route outside guards", () => {
  const route = `app.get("/version", (_req, res) => res.send("1.0.0"));`;

  it("stops the app at startup", () => {
    const { status, stderr } = run(`${route} create().install(app);`);
    expect(status).toBe(1);
    expect(stderr).toContain("GET /version");
  });

  it("is accepted once listed in allowUnguarded", () => {
    const result = run(`${route} create({ allowUnguarded: ["GET /version"] }).install(app);`);
    // Compared as a whole, so that a failure shows what the process printed.
    expect(result).toMatchObject({ status: 0 });
  });
});
