import type { Server } from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";
import { MemoryStore, type LogEvent } from "@egide-js/core";
import express, { type Express } from "express";
import { onTestFinished } from "vitest";
import { createEgide, type Egide, type EgideOptions } from "../src/index.js";

export interface User {
  id: string;
}

export const HASH_KEY = "0123456789abcdef0123456789abcdef";

interface Setup {
  egide: Egide<User>;
  events: LogEvent[];
}

/** An enforce-mode instance where the Authorization header is the user id. */
export function setup(options: Partial<EgideOptions<User>> = {}): Setup {
  const events: LogEvent[] = [];
  const egide = createEgide<User>({
    mode: "enforce",
    store: new MemoryStore(),
    hashKey: HASH_KEY,
    trustProxy: false,
    identify: (req) => {
      const id = req.get("authorization");
      return id === undefined ? null : { id };
    },
    log: (event) => {
      events.push(event);
    },
    ...options,
  });
  return { egide, events };
}

export interface Running {
  port: number;
  url: string;
}

/** Closed when the current test ends. */
export async function listen(app: Express): Promise<Running> {
  const server = await new Promise<Server>((resolve, reject) => {
    const starting = app.listen(0, "127.0.0.1", (error?: Error) => {
      if (error === undefined) resolve(starting);
      else reject(error);
    });
  });
  closeAfterTest(server);
  const { port } = server.address() as AddressInfo;
  return { port, url: `http://127.0.0.1:${String(port)}` };
}

export function closeAfterTest(server: Server): void {
  onTestFinished(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      }),
  );
}

export function start(egide: Egide<User>, app = express()): Promise<Running> {
  egide.install(app);
  return listen(app);
}

export function open(port: number): Socket {
  const socket = connect(port, "127.0.0.1");
  // A server that stops reading an upload resets the connection; tests look at what was received.
  socket.on("error", () => undefined);
  onTestFinished(() => {
    socket.destroy();
  });
  return socket;
}

/** Sends the lines as a request head and returns the raw response, once complete or cut by the server. */
export function send(port: number, lines: readonly string[], body = ""): Promise<string> {
  const socket = open(port);
  const response = readResponse(socket, lines[0]?.startsWith("HEAD ") === true);
  socket.write(`${lines.join("\r\n")}\r\nHost: test\r\n\r\n${body}`);
  return response;
}

export function readResponse(socket: Socket, isHead = false): Promise<string> {
  return new Promise((resolve) => {
    let received = "";
    socket.setEncoding("latin1");
    socket.on("data", (chunk: string) => {
      received += chunk;
      if (isComplete(received, isHead)) {
        resolve(received);
      }
    });
    socket.on("close", () => {
      resolve(received);
    });
  });
}

function isComplete(response: string, isHead: boolean): boolean {
  const end = response.indexOf("\r\n\r\n");
  if (end === -1) {
    return false;
  }
  const length = /^content-length: (\d+)$/im.exec(response.slice(0, end))?.[1] ?? "0";
  return isHead || response.length >= end + 4 + Number(length);
}

export function withoutDate(response: string): string {
  return response.replace(/^Date: .*$/m, "Date: -");
}

export function statusOf(response: string): number {
  return Number(response.split(" ")[1]);
}
