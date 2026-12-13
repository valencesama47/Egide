import { describe, expect, it, vi } from "vitest";
import { rawResponse, startBank } from "./helpers.ts";

describe.each(["enforce", "observe"] as const)("reading the account of another customer in %s mode", (mode) => {
  it("gets the bytes of an unknown route, and the handler does not run", async () => {
    const { port, bank, alice, events } = await startBank({ mode });
    const transfersOf = vi.spyOn(bank, "transfersOf");
    const unknown = await rawResponse(port, "GET /no-such-route", "bob");
    expect(unknown).toMatch(/^HTTP\/1\.1 404 /);

    for (const path of [`/accounts/${alice.id}`, `/accounts/${alice.id}/transfers`, `/accounts/${crypto.randomUUID()}`]) {
      await expect(rawResponse(port, `GET ${path}`, "bob")).resolves.toBe(unknown);
    }
    expect(transfersOf).not.toHaveBeenCalled();
    expect(events).toMatchObject([
      { signal: "access.denied", route: "GET /accounts/:id" },
      { signal: "access.denied", route: "GET /accounts/:id/transfers" },
      { signal: "access.denied", route: "GET /accounts/:id" },
    ]);
  });
});

describe("acting on the account of another customer", () => {
  it("cannot rename it", async () => {
    const { request, bank, alice } = await startBank();
    const response = await request(`/accounts/${alice.id}`, { as: "bob", method: "PATCH", body: { label: "Mine" } });
    expect(response.status).toBe(404);
    expect(bank.account(alice.id)).toEqual(alice);
  });

  it("cannot take money from it", async () => {
    const { request, bank, alice, bob } = await startBank();
    const body = { from: alice.id, to: bob.id, amount: 5_000 };
    const response = await request("/transfers", { as: "bob", method: "POST", body });
    expect(response.status).toBe(404);
    expect(bank.account(alice.id)?.balance).toBe(10_000);
  });
});

describe("sending input the route does not declare", () => {
  it.each([
    ["a role", { label: "Checking", isAdmin: true }],
    ["a balance", { label: "Checking", balance: 1_000_000 }],
    ["a nested value", { label: { isAdmin: true } }],
  ])("refuses %s", async (_name, body) => {
    const { request, bank, alice, events } = await startBank();
    const response = await request(`/accounts/${alice.id}`, { as: "alice", method: "PATCH", body });
    expect(response.status).toBe(400);
    expect(bank.account(alice.id)).toEqual(alice);
    expect(events).toMatchObject([{ signal: "input.invalid" }]);
    expect(JSON.stringify(events)).not.toContain("isAdmin");
  });

  it.each(["?owner=bob", "/transfers?limit=101"])("refuses the query of %s", async (suffix) => {
    const { request, alice } = await startBank();
    const response = await request(`/accounts/${alice.id}${suffix}`, { as: "alice" });
    expect(response.status).toBe(400);
  });

  it.each([-5_000, 0, 0.5, "5000"])("refuses a transfer of %j", async (amount) => {
    const { request, bank, alice, bob } = await startBank();
    const body = { from: alice.id, to: bob.id, amount };
    const response = await request("/transfers", { as: "alice", method: "POST", body });
    expect(response.status).toBe(400);
    expect(bank.account(alice.id)?.balance).toBe(10_000);
  });
});

describe("repeating requests", () => {
  async function sendTransfers({ request, alice, bob }: Awaited<ReturnType<typeof startBank>>): Promise<Response[]> {
    const body = { from: alice.id, to: bob.id, amount: 1 };
    const responses: Response[] = [];
    for (let i = 0; i < 6; i++) {
      responses.push(await request("/transfers", { as: "alice", method: "POST", body }));
    }
    return responses;
  }

  it("blocks the sixth transfer of the minute", async () => {
    const demo = await startBank();
    const responses = await sendTransfers(demo);
    expect(responses.map(({ status }) => status)).toEqual([201, 201, 201, 201, 201, 429]);
    expect(Number(responses.at(-1)?.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(demo.bank.account(demo.alice.id)?.balance).toBe(9_995);
  });

  it("only logs it in observe mode", async () => {
    const demo = await startBank({ mode: "observe" });
    const responses = await sendTransfers(demo);
    expect(responses.map(({ status }) => status)).toEqual([201, 201, 201, 201, 201, 201]);
    expect(demo.events).toMatchObject([{ signal: "limit.exceeded", limit: "route", mode: "observe" }]);
  });

  it("counts by socket address when X-Forwarded-For is forged", async () => {
    const { request } = await startBank();
    const statuses: number[] = [];
    for (let i = 1; i <= 11; i++) {
      const { status } = await request("/exchange-rates", { headers: { "X-Forwarded-For": `203.0.113.${String(i)}` } });
      statuses.push(status);
    }
    expect(statuses).toEqual([...Array<number>(10).fill(200), 429]);
  });
});

describe("probing without a token", () => {
  it.each([
    ["no token", {}],
    ["an unknown token", { Authorization: "Bearer mallory" }],
  ])("gets a 401 for invalid input with %s", async (_name, headers) => {
    const { request } = await startBank();
    const response = await request("/transfers", { method: "POST", body: { isAdmin: true }, headers });
    expect(response.status).toBe(401);
  });
});
