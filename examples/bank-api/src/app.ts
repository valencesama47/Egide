import { MemoryStore, notFound, reply } from "@egide-js/core";
import { createEgide, type EgideOptions } from "@egide-js/express";
import express, { type Express } from "express";
import { z } from "zod";
import type { Bank } from "./bank.ts";
import { allowUnguarded } from "./unguarded.ts";

export interface Customer {
  id: string;
}

export interface AppOptions extends Pick<EgideOptions<Customer>, "mode" | "hashKey" | "trustProxy" | "log"> {
  bank: Bank;
  /** Customers by access token. A real API checks a session or a signed token instead. */
  customers: ReadonlyMap<string, Customer>;
}

const label = z.string().trim().min(1).max(80);
const accountParams = z.strictObject({ id: z.uuid() });
// Query values are strings, hence the coercion.
const page = z.strictObject({
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export function createApp({ bank, customers, ...options }: AppOptions): Express {
  const egide = createEgide<Customer>({
    ...options,
    store: new MemoryStore(),
    ipLimit: { max: 300, per: "1m" },
    identify: (req) => {
      const token = /^Bearer (\S+)$/.exec(req.get("authorization") ?? "")?.[1];
      return token === undefined ? null : (customers.get(token) ?? null);
    },
    allowUnguarded,
  });

  const owns = (customer: Customer, accountId: string): boolean => bank.account(accountId)?.owner === customer.id;

  const accounts = egide.guard({ prefix: "/accounts" });

  accounts.get("/", { input: { query: page }, who: "identified" }, ({ user, input }) => bank.accountsOf(user.id, input.query));

  accounts.get(
    "/:id",
    {
      input: { params: accountParams },
      who: ({ user, input }) => owns(user, input.params.id),
    },
    ({ input }) => bank.account(input.params.id) ?? notFound(),
  );

  accounts.patch(
    "/:id",
    {
      input: { params: accountParams, body: z.strictObject({ label }) },
      who: ({ user, input }) => owns(user, input.params.id),
    },
    ({ input }) => bank.rename(input.params.id, input.body.label) ?? notFound(),
  );

  accounts.get(
    "/:id/transfers",
    {
      input: { params: accountParams, query: page },
      who: ({ user, input }) => owns(user, input.params.id),
    },
    ({ input }) => bank.transfersOf(input.params.id, input.query),
  );

  egide.guard({ prefix: "/transfers" }).post(
    "/",
    {
      input: { body: z.strictObject({ from: z.uuid(), to: z.uuid(), amount: z.int().positive() }) },
      who: ({ user, input }) => owns(user, input.body.from),
      limit: { max: 5, per: "1m" },
    },
    ({ input: { body } }) => {
      const transfer = bank.transfer(body.from, body.to, body.amount);
      // One answer for a missing account and a low balance. A transfer that works still shows that
      // the account exists: random ids and the limit make guessing impractical.
      return transfer === undefined
        ? reply({ status: 422, body: { error: "transfer_refused" } })
        : reply({ status: 201, body: transfer });
    },
  );

  egide
    .guard({ prefix: "/exchange-rates" })
    .get("/", { who: "public", limit: { max: 10, per: "1m" } }, () => ({ base: "EUR", rates: { USD: 1.1, GBP: 0.85 } }));

  const app = express();
  app.get("/health", (_req, res) => {
    res.send("ok");
  });
  egide.install(app);
  return app;
}
