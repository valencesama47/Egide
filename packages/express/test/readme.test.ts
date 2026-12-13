import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

// pnpm typecheck compiles the fixtures, so keeping them equal keeps the README examples compiling.
it("shows the examples that are type-checked in fixtures/", () => {
  const examples = [...read("../README.md").matchAll(/^```ts\n(.*?)^```$/gms)].map((match) => match[1]);
  expect(examples).toEqual([
    read("fixtures/readme-example.ts"),
    read("fixtures/readme-unguarded.ts"),
    read("fixtures/readme-client-errors.ts"),
  ]);
});
