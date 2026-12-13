import { randomBytes } from "node:crypto";
import { createApp, type Customer } from "./app.ts";
import { Bank } from "./bank.ts";

const port = Number(process.env.PORT ?? "3000");
const bank = new Bank();
const customers = new Map<string, Customer>();

for (const id of ["alice", "bob"]) {
  // New tokens at each start, so that none is ever written in the repository.
  const token = randomBytes(24).toString("base64url");
  customers.set(token, { id });
  const account = bank.open(id, "Checking", 100_000);
  process.stdout.write(`${id}: account ${account.id}, token ${token}\n`);
}

const app = createApp({
  // createEgide() refuses any other value.
  mode: (process.env.EGIDE_MODE ?? "enforce") as "observe" | "enforce",
  hashKey: process.env.EGIDE_HASH_KEY ?? "",
  // Clients connect directly. Behind a reverse proxy, set the number of proxies instead.
  trustProxy: false,
  bank,
  customers,
});

app.listen(port, "127.0.0.1", (error) => {
  if (error !== undefined) {
    throw error;
  }
  process.stdout.write(`listening on http://127.0.0.1:${String(port)}\n`);
});
