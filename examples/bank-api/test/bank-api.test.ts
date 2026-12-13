import { describe, expect, it } from "vitest";
import { startBank } from "./helpers.ts";

describe("a customer", () => {
  it("lists their own accounts", async () => {
    const { request, alice } = await startBank();
    const response = await request("/accounts", { as: "alice" });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual([alice]);
    const next = await request("/accounts?offset=1", { as: "alice" });
    await expect(next.json()).resolves.toEqual([]);
  });

  it("reads and renames an account", async () => {
    const { request, alice } = await startBank();
    const renamed = await request(`/accounts/${alice.id}`, { as: "alice", method: "PATCH", body: { label: " Holidays " } });
    expect(renamed.status).toBe(200);
    const response = await request(`/accounts/${alice.id}`, { as: "alice" });
    await expect(response.json()).resolves.toEqual({ ...alice, label: "Holidays" });
  });

  it("sends money and sees the transfers, newest first", async () => {
    const { request, bank, alice, bob } = await startBank();
    for (const amount of [1_000, 2_500]) {
      const response = await request("/transfers", { as: "alice", method: "POST", body: { from: alice.id, to: bob.id, amount } });
      expect(response.status).toBe(201);
    }
    expect(bank.account(alice.id)?.balance).toBe(6_500);
    expect(bank.account(bob.id)?.balance).toBe(13_500);

    const all = await request(`/accounts/${bob.id}/transfers`, { as: "bob" });
    await expect(all.json()).resolves.toMatchObject([{ amount: 2_500 }, { amount: 1_000 }]);
    const second = await request(`/accounts/${bob.id}/transfers?offset=1&limit=1`, { as: "bob" });
    await expect(second.json()).resolves.toMatchObject([{ amount: 1_000 }]);
  });

  it("gets the same answer for every refused transfer", async () => {
    const { request, bank, alice, bob } = await startBank();
    const refused = [
      { from: alice.id, to: bob.id, amount: 10_001 },
      { from: alice.id, to: crypto.randomUUID(), amount: 1 },
      { from: alice.id, to: alice.id, amount: 1 },
    ];
    for (const body of refused) {
      const response = await request("/transfers", { as: "alice", method: "POST", body });
      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toEqual({ error: "transfer_refused" });
    }
    expect(bank.account(alice.id)?.balance).toBe(10_000);
  });
});

it("answers anonymous callers on public routes", async () => {
  const { request } = await startBank();
  expect((await request("/health")).status).toBe(200);
  expect((await request("/exchange-rates")).status).toBe(200);
});
