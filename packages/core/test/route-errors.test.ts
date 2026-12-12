import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const tscPath = join(dirname(require.resolve("typescript-native/package.json")), "bin", "tsc");
const fixtures = fileURLToPath(new URL("fixtures/", import.meta.url));

function compileFixtures(): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [tscPath, "-p", join(fixtures, "tsconfig.json"), "--pretty", "false"],
      { cwd: fixtures },
      (error, stdout) => {
        // tsc exits with a numeric code when it reports errors; anything else means it did not run.
        if (error !== null && typeof error.code !== "number") {
          reject(new Error("tsc did not run", { cause: error }));
          return;
        }
        resolve(stdout);
      },
    );
  });
}

// R04: vitest's @ts-expect-error cannot tell which error fired, so the compiler output is read directly.
describe("route type errors", () => {
  it("reports a missing who on the rules argument, not as an overload mismatch", async () => {
    const output = await compileFixtures();
    const errors = output.split("\n").filter((line) => line.includes(": error TS"));

    expect(errors).toHaveLength(1);
    // The repository compiles with TypeScript 7, which reports TS2741 on the rules argument (TypeScript 6
    // wraps the same message in TS2345). TS2769 would mean overloads crept back in.
    expect(errors[0]).toMatch(/^missing-who\.ts\(7,10\): error TS2741: /);
    expect(errors[0]).toContain("Property 'who' is missing");
    expect(errors[0]).toContain("RouteRules<");
  }, 30_000);
});
