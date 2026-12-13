import type { Server } from "node:http";
import { connect, type AddressInfo } from "node:net";
import type { LogEvent } from "@egide-js/core";
import { onTestFinished } from "vitest";
import { createApp, type AppOptions } from "../src/app.ts";
import { Bank, type Account } from "../src/bank.ts";

export const HASH_KEY = "0123456789abcdef0123456789abcdef";

export interface Demo {
  bank: Bank;
  alice: Account;
  bob: Account;
  events: LogEvent[];
  port: number;
  /** The token of a customer is their id. Undefined for an anonymous caller. */
  request: (path: string, options?: RequestOptions) => Promise<Response>;
}

export interface RequestOptions {
  as?: "alice" | "bob";
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

/** Alice and Bob each own one account with 100.00. Closed when the current test ends. */
export async function startBank(options: Partial<AppOptions> = {}): Promise<Demo> {
  const bank = new Bank();
  const alice = bank.open("alice", "Checking", 10_000);
  const bob = bank.open("bob", "Checking", 10_000);
  const events: LogEvent[] = [];
  const app = createApp({
    mode: "enforce",
    hashKey: HASH_KEY,
    trustProxy: false,
    log: (event) => {
      events.push(event);
    },
    bank,
    customers: new Map([
      ["alice", { id: "alice" }],
      ["bob", { id: "bob" }],
    ]),
    ...options,
  });
  const server = await new Promise<Server>((resolve, reject) => {
    const starting = app.listen(0, "127.0.0.1", (error) => {
      if (error === undefined) resolve(starting);
      else reject(error);
    });
  });
  onTestFinished(() => {
    server.close();
    server.closeAllConnections();
  });
  const { port } = server.address() as AddressInfo;

  const request: Demo["request"] = (path, { as, method = "GET", body, headers = {} } = {}) =>
    fetch(`http://127.0.0.1:${String(port)}${path}`, {
      method,
      headers: {
        ...(as === undefined ? {} : { Authorization: `Bearer ${as}` }),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  return { bank, alice, bob, events, port, request };
}

/** The whole response as received, with the Date header masked. fetch() would hide some of it. */
export function rawResponse(port: number, requestLine: string, token: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1");
    let received = "";
    socket.setEncoding("latin1");
    socket.on("data", (chunk: string) => {
      received += chunk;
    });
    socket.on("end", () => {
      resolve(received.replace(/^Date: .*$/m, "Date: -"));
    });
    socket.on("error", reject);
    socket.write(`${requestLine} HTTP/1.1\r\nHost: bank\r\nAuthorization: Bearer ${token}\r\nConnection: close\r\n\r\n`);
  });
}
