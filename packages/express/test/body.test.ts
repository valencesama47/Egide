import { once } from "node:events";
import type { ServerResponse } from "node:http";
import { gzipSync } from "node:zlib";
import type { LogEvent } from "@egide-js/core";
import express, { type RequestHandler } from "express";
import { describe, expect, it, vi, type Mock } from "vitest";
import { z } from "zod";
import { open, readResponse, send, setup, start, statusOf, type Running } from "./helpers.js";

const BODY_LIMIT = 100;
const JSON_HEADER = "Content-Type: application/json";
const CHUNKED = "Transfer-Encoding: chunked";

interface Api extends Running {
  events: LogEvent[];
  handler: Mock<(body: unknown) => void>;
}

/** POST /items needs a label, POST /empty takes no body. Both answer 200. */
async function startApi(before: RequestHandler[] = []): Promise<Api> {
  const { egide, events } = setup({ bodyLimit: BODY_LIMIT });
  const handler = vi.fn<(body: unknown) => void>();
  const guard = egide.guard();
  guard.post("/items", { input: { body: z.strictObject({ label: z.string() }) }, who: "public" }, ({ input }) => {
    handler(input.body);
    return "ok";
  });
  guard.post("/empty", { who: "public" }, ({ input }) => {
    handler(input.body);
    return "ok";
  });
  const app = express();
  for (const middleware of before) {
    app.use(middleware);
  }
  return { ...(await start(egide, app)), events, handler };
}

function post(api: Api, path: string, headers: string[], body: string): Promise<string> {
  return send(api.port, [`POST ${path} HTTP/1.1`, ...headers], body);
}

function sized(body: string): string {
  return `Content-Length: ${String(Buffer.byteLength(body))}`;
}

function chunk(body: string): string {
  return `${Buffer.byteLength(body).toString(16)}\r\n${body}\r\n`;
}

describe("JSON bodies", () => {
  it.each(["application/json", "application/json; charset=utf-8", "APPLICATION/JSON", "application/vnd.api+json"])(
    "accepts %s",
    async (type) => {
      const api = await startApi();

      const response = await fetch(`${api.url}/items`, {
        method: "POST",
        headers: { "content-type": type },
        body: '{"label":"x"}',
      });

      expect(response.status).toBe(200);
      expect(api.handler).toHaveBeenCalledWith({ label: "x" });
    },
  );

  it("accepts a chunked body", async () => {
    const api = await startApi();
    const body = `${chunk('{"label"')}${chunk(':"x"}')}0\r\n\r\n`;

    expect(statusOf(await post(api, "/items", [JSON_HEADER, CHUNKED], body))).toBe(200);
    expect(api.handler).toHaveBeenCalledWith({ label: "x" });
  });

  it("accepts a compressed body and applies the limit to its decoded size", async () => {
    const api = await startApi();
    const postGzip = (label: string): Promise<Response> =>
      fetch(`${api.url}/items`, {
        method: "POST",
        headers: { "content-type": "application/json", "content-encoding": "gzip" },
        body: gzipSync(JSON.stringify({ label })),
      });

    expect((await postGzip("x")).status).toBe(200);
    expect((await postGzip("x".repeat(10_000))).status).toBe(400);
  });

  it("accepts a body of exactly bodyLimit bytes", async () => {
    const api = await startApi();
    const body = JSON.stringify({ label: "x".repeat(BODY_LIMIT - 12) });

    expect(body).toHaveLength(BODY_LIMIT);
    expect(statusOf(await post(api, "/items", [JSON_HEADER, sized(body)], body))).toBe(200);
  });

  const valid = '{"label":"x"}';
  it.each<[string, string[], string]>([
    ["malformed JSON", [JSON_HEADER], '{"label":'],
    ["a JSON primitive", [JSON_HEADER], '"label"'],
    ["only whitespace", [JSON_HEADER], "  "],
    ["another content type", ["Content-Type: text/plain"], valid],
    ["a form", ["Content-Type: application/x-www-form-urlencoded"], "label=x"],
    ["no content type", [], valid],
    ["a malformed content type", ["Content-Type: application/json; ="], "{"],
    ["an unknown charset", ["Content-Type: application/json; charset=latin1"], valid],
    ["an unsupported utf charset", ["Content-Type: application/json; charset=utf-99"], valid],
    ["an unknown content encoding", [JSON_HEADER, "Content-Encoding: lzma"], valid],
    ["a body that is not compressed as announced", [JSON_HEADER, "Content-Encoding: gzip"], valid],
    ["one byte over the limit", [JSON_HEADER], JSON.stringify({ label: "x".repeat(BODY_LIMIT - 11) })],
  ])("refuses %s", async (_case, headers, body) => {
    const api = await startApi();

    const response = await post(api, "/items", [...headers, sized(body)], body);

    expect(statusOf(response)).toBe(400);
    expect(response).toMatch(/\r\n\r\n\{"error":"invalid_input"\}$/);
    expect(api.handler).not.toHaveBeenCalled();
    expect(api.events).toMatchObject([{ type: "incident", signal: "input.invalid", issues: [{ path: ["body"], code: "invalid_body" }] }]);
  });

  it("refuses a JSON body on a route without a body schema", async () => {
    const api = await startApi();

    expect(statusOf(await post(api, "/empty", [JSON_HEADER, sized("{}")], "{}"))).toBe(400);
    expect(api.events).toMatchObject([{ issues: [{ path: ["body"], code: "unexpected_body" }] }]);
  });
});

describe("empty bodies", () => {
  it.each<[string, string[], string]>([
    ["no length and no encoding", [], ""],
    ["a content length of 0", ["Content-Length: 0"], ""],
    ["a content length of 0 and a JSON type", [JSON_HEADER, "Content-Length: 0"], ""],
    ["a chunked JSON body of zero bytes", [JSON_HEADER, CHUNKED], "0\r\n\r\n"],
    ["a chunked body of zero bytes without a type", [CHUNKED], "0\r\n\r\n"],
  ])("takes %s as no body", async (_case, headers, body) => {
    const api = await startApi();

    expect(statusOf(await post(api, "/empty", headers, body))).toBe(200);
    expect(api.handler).toHaveBeenCalledWith(undefined);
    expect(statusOf(await post(api, "/items", headers, body))).toBe(400);
  });

  it("refuses a chunked body without a type as soon as one byte comes", async () => {
    const api = await startApi();

    const response = await post(api, "/empty", [CHUNKED], chunk("x"));

    expect(statusOf(response)).toBe(400);
    expect(response).toContain("Connection: close\r\n");
  });
});

describe("oversized uploads", () => {
  it("answers on the announced length alone and closes the connection", async () => {
    const api = await startApi();

    const response = await post(api, "/items", [JSON_HEADER, "Content-Length: 1000000000"], "");

    expect(statusOf(response)).toBe(400);
    expect(response).toContain("Connection: close\r\n");
  });

  it.each([
    ["identity", []],
    ["gzip", ["Content-Encoding: gzip"]],
  ])("stops an endless chunked upload (%s)", async (_case, encoding) => {
    const api = await startApi();
    const socket = open(api.port);
    const closed = once(socket, "close");
    const response = readResponse(socket);
    socket.write(["POST /items HTTP/1.1", "Host: test", JSON_HEADER, CHUNKED, ...encoding, "", ""].join("\r\n"));
    // Level 0 stores the bytes, so the compressed stream is valid and still goes past the limit.
    const bytes = encoding.length === 0 ? "x".repeat(400) : gzipSync("x".repeat(400), { level: 0 }).toString("latin1");
    socket.write(Buffer.from(`${bytes.length.toString(16)}\r\n${bytes}\r\n`, "latin1"));

    expect(statusOf(await response)).toBe(400);
    await closed;
  });

  it("keeps the connection open after a refused body that was read", async () => {
    const api = await startApi();

    expect(await post(api, "/items", [JSON_HEADER, sized("{}")], "{}")).toContain("Connection: keep-alive\r\n");
  });
});

/** A middleware and the first response that goes through it. */
function captureResponse(): { middleware: RequestHandler; response: Promise<ServerResponse> } {
  const { promise, resolve } = Promise.withResolvers<ServerResponse>();
  return {
    middleware: (_req, res, next) => {
      resolve(res);
      next();
    },
    response: promise,
  };
}

// Longer than the pipeline needs to start reading the body, or to react to a closed connection.
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

describe("a client that leaves while its body is read", () => {
  it.each<[string, string[]]>([
    ["a JSON body", [JSON_HEADER, "Content-Length: 50"]],
    ["a compressed body", [JSON_HEADER, "Content-Length: 50", "Content-Encoding: gzip"]],
    ["a chunked body without a type", [CHUNKED]],
  ])("is neither reported nor answered, with %s", async (_case, headers) => {
    const { middleware, response } = captureResponse();
    const api = await startApi([middleware]);
    const socket = open(api.port);
    socket.write(["POST /items HTTP/1.1", "Host: test", ...headers, "", ""].join("\r\n"));
    const res = await response;
    const end = vi.spyOn(res, "end");
    await settle();
    socket.destroy();
    await once(res, "close");
    await settle();

    expect(api.events).toEqual([]);
    expect(api.handler).not.toHaveBeenCalled();
    expect(end).not.toHaveBeenCalled();
  });

  it("is not reported when it left before the body was needed", async () => {
    const identified = Promise.withResolvers<{ id: string }>();
    const { egide, events } = setup({ identify: () => identified.promise });
    const handler = vi.fn();
    egide.guard().post("/items", { input: { body: z.strictObject({}) }, who: "public" }, handler);
    const { middleware, response } = captureResponse();
    const { port } = await start(egide, express().use(middleware));
    const socket = open(port);
    socket.write(["POST /items HTTP/1.1", "Host: test", JSON_HEADER, "Content-Length: 50", "", ""].join("\r\n"));
    const res = await response;
    socket.destroy();
    await once(res, "close");
    identified.resolve({ id: "bob" });
    await settle();

    expect(events).toEqual([]);
    expect(handler).not.toHaveBeenCalled();
  });
});

describe("a body read before Egide", () => {
  // install() refuses express.json() itself, but cannot see it in another function.
  const parseJson: RequestHandler = express.json();
  const wrappedParser: RequestHandler = (req, res, next) => {
    void parseJson(req, res, next);
  };

  it("fails closed when a global parser ran first", async () => {
    const api = await startApi([wrappedParser]);

    const response = await post(api, "/items", [JSON_HEADER, sized('{"label":"x"}')], '{"label":"x"}');

    expect(statusOf(response)).toBe(500);
    expect(response).toMatch(/\{"error":"internal"\}$/);
    expect(api.handler).not.toHaveBeenCalled();
    expect(api.events).toEqual([
      { type: "egide.body_already_parsed", at: expect.any(String) as string, route: "POST /items" },
    ]);
  });

  it("serves requests without a body behind a global parser", async () => {
    const api = await startApi([wrappedParser]);

    expect(statusOf(await post(api, "/empty", [], ""))).toBe(200);
  });

  const consume: RequestHandler = (req, _res, next) => {
    req.resume().once("end", () => {
      next();
    });
  };
  const decode: RequestHandler = (req, _res, next) => {
    req.setEncoding("utf8");
    next();
  };

  it.each([
    ["consumed the stream", consume],
    ["set an encoding on it", decode],
  ])("answers 500 without blaming the caller when a middleware %s", async (_case, middleware) => {
    const api = await startApi([middleware]);

    const response = await post(api, "/items", [JSON_HEADER, sized('{"label":"x"}')], '{"label":"x"}');

    expect(statusOf(response)).toBe(500);
    expect(api.handler).not.toHaveBeenCalled();
    expect(api.events).toMatchObject([{ type: "internal.error", stage: "input", route: "POST /items" }]);
  });
});
