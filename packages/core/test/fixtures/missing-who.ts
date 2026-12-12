// Compiled by route-errors.test.ts, which expects exactly one error: the missing who below.
import { z } from "zod";
import type { GuardMethod } from "../../src/index.js";

declare const get: GuardMethod<{ id: string }>;

get("/", { input: { body: z.strictObject({ label: z.string() }) } }, () => undefined);
