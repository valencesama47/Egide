import egide from "@egide-js/eslint-plugin";
import { defineConfig } from "eslint/config";
import repository from "../../eslint.config.js";
import { allowUnguarded } from "./src/unguarded.ts";

export default defineConfig(repository, {
  files: ["src/**"],
  extends: [egide.configs.recommended],
  rules: { "egide/no-unguarded-route": ["error", { allow: allowUnguarded }] },
});
