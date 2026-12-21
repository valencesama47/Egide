import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";
import { HASH_KEY } from "./helpers.js";

const DOCS = new URL("../../../docs/", import.meta.url);
const fixture = (name: string): URL => new URL(`fixtures/docs-${name}.ts`, import.meta.url);
const read = (url: URL): string => readFileSync(url, "utf8");

// Blocks marked "ts ignore" only show a line to add and do not compile on their own.
it.each([
  ["getting-started.md", ["getting-started"]],
  ["fr/guide.md", ["getting-started"]],
  ["configuration.md", ["secret", "map-error", "log"]],
])("%s shows the examples that are type-checked in fixtures/", (page, names) => {
  const examples = [...read(new URL(page, DOCS)).matchAll(/^```ts\n(.*?)^```$/gms)].map((match) => match[1]);
  expect(examples).toEqual(names.map((name) => read(fixture(name))));
});

it.each(["getting-started.md", "configuration.md", "observe-mode.md", "limits.md", "fr/guide.md"])(
  "%s only links to files that exist",
  (page) => {
    const url = new URL(page, DOCS);
    const links = [...read(url).matchAll(/\]\((?!https?:|#)([^)#]+)/g)].map((match) => match[1] ?? "");
    expect(links.filter((link) => !existsSync(new URL(link, url)))).toEqual([]);
  },
);

describe("the server of the getting started guide", () => {
  async function startServer(): Promise<{ url: string; events: string[] }> {
    const port = await freePort();
    const server = spawn(process.execPath, [fileURLToPath(fixture("getting-started"))], {
      env: { ...process.env, EGIDE_HASH_KEY: HASH_KEY, PORT: String(port) },
      stdio: ["ignore", "pipe", "inherit"],
    });
    onTestFinished(() => {
      server.kill();
    });
    const events: string[] = [];
    createInterface({ input: server.stdout }).on("line", (line) => {
      events.push((JSON.parse(line) as { signal: string }).signal);
    });
    const url = `http://127.0.0.1:${String(port)}`;
    await expect.poll(() => fetch(`${url}/health`).then(({ status }) => status, () => 0), { timeout: 10_000 }).toBe(200);
    return { url, events };
  }

  it("answers as the guide says", { timeout: 20_000 }, async () => {
    const { url, events } = await startServer();
    const as = (token: string): RequestInit => ({ headers: { Authorization: `Bearer ${token}` } });
    const post = (body: unknown): RequestInit => ({
      method: "POST",
      headers: { Authorization: "Bearer alice-token", "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    expect((await fetch(`${url}/notes/1`, as("alice-token"))).status).toBe(200);
    expect((await fetch(`${url}/notes/1`, as("bob-token"))).status).toBe(404);
    expect((await fetch(`${url}/notes/1`)).status).toBe(401);
    const anonymous = { ...post({ text: "Call Bob" }), headers: { "Content-Type": "application/json" } };
    expect((await fetch(`${url}/notes`, anonymous)).status).toBe(401);
    expect((await fetch(`${url}/notes`, post({ text: "Call Bob", isAdmin: true }))).status).toBe(400);
    expect((await fetch(`${url}/notes`, post({ text: "Call Bob" }))).status).toBe(201);
    await expect.poll(() => events).toEqual(["access.denied", "input.invalid"]);
  });
});

async function freePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, "close");
  return port;
}
