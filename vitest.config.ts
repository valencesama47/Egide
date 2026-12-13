import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "core",
          root: "packages/core",
          include: ["test/**/*.test.ts"],
        },
      },
      {
        test: {
          name: "express",
          root: "packages/express",
          include: ["test/**/*.test.ts"],
        },
      },
      {
        test: {
          name: "eslint-plugin",
          root: "packages/eslint-plugin",
          include: ["test/**/*.test.ts"],
        },
      },
      {
        test: {
          name: "scripts",
          root: "scripts",
          include: ["test/**/*.test.ts"],
        },
      },
      {
        test: {
          name: "bank-api",
          root: "examples/bank-api",
          include: ["test/**/*.test.ts"],
        },
      },
      {
        test: {
          name: "types",
          include: ["packages/*/test/**/*.test-d.ts"],
          typecheck: {
            enabled: true,
            only: true,
            include: ["packages/*/test/**/*.test-d.ts"],
            tsconfig: "tsconfig.typecheck.json",
          },
        },
      },
    ],
    coverage: {
      provider: "v8",
      include: ["packages/*/src/**/*.ts"],
      thresholds: {
        "packages/core/src/**": {
          statements: 90,
          branches: 90,
          functions: 90,
          lines: 90,
        },
      },
    },
  },
});
