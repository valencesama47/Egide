import type { IncomingMessage } from "node:http";
import type { BodyResult } from "@egide-js/core/adapter";
import express, { type Request, type RequestHandler, type Response } from "express";

type BodyReader = (req: Request, res: Response) => Promise<BodyResult>;

const JSON_TYPES = ["application/json", "application/*+json"];

const EMPTY: BodyResult = { kind: "empty" };
const INVALID: BodyResult = { kind: "invalid" };
const ABORTED: BodyResult = { kind: "aborted" };

/** True when the headers announce a body. A chunked body may still turn out to be empty. */
export function announcesBody(req: IncomingMessage): boolean {
  return isChunked(req) || contentLength(req) > 0;
}

/**
 * `bodyLimit` applies to the bytes received and, for a compressed body, to the decoded size too.
 * Resolves as soon as the limit is passed, with the rest unread: the caller must close the connection.
 * Rejects when something else already read the body, which is a fault of the application.
 */
export function createBodyReader(bodyLimit: number): BodyReader {
  // express.json() turns an empty body into {}; verify sees the decoded bytes and tells them apart.
  const emptyBodies = new WeakSet<IncomingMessage>();
  const parseJson = express.json({
    limit: bodyLimit,
    strict: true,
    type: JSON_TYPES,
    verify: (req, _res, decoded) => {
      if (decoded.length === 0) {
        emptyBodies.add(req);
      }
    },
  });

  return async (req, res) => {
    if (!announcesBody(req)) {
      return EMPTY;
    }
    if (isAborted(req)) {
      return ABORTED;
    }
    if (req.readableDidRead) {
      throw new Error("egide: the request body was read before Egide could parse it");
    }
    if (typeof req.is(JSON_TYPES) !== "string") {
      return isChunked(req) ? waitForFirstByte(req) : INVALID;
    }
    if (contentLength(req) > bodyLimit) {
      return INVALID;
    }
    const failure = await runParser(parseJson, req, res, bodyLimit);
    if (failure !== undefined) {
      return failure;
    }
    return emptyBodies.has(req) ? EMPTY : { kind: "json", value: req.body as unknown };
  };
}

/**
 * Resolves to undefined once req.body is set. express.json() alone is not enough: past the limit it
 * first drains the whole upload, and with a compressed body it never settles if the client leaves.
 */
function runParser(
  parseJson: RequestHandler,
  req: Request,
  res: Response,
  bodyLimit: number,
): Promise<BodyResult | undefined> {
  return new Promise((resolve, reject) => {
    let received = 0;
    const onData = (chunk: Buffer): void => {
      received += chunk.length;
      if (received > bodyLimit) {
        resolve(INVALID);
      }
    };
    req.on("data", onData);
    req.once("close", () => {
      if (isAborted(req)) {
        resolve(ABORTED);
      }
    });
    void parseJson(req, res, (error?: unknown) => {
      if (error === undefined) {
        resolve(undefined);
      } else if (isAborted(req)) {
        resolve(ABORTED);
      } else if (isServerFault(error)) {
        reject(new Error("egide: the request body could not be read", { cause: error }));
      } else {
        resolve(INVALID);
      }
    });
  });
}

function waitForFirstByte(req: IncomingMessage): Promise<BodyResult> {
  return new Promise((resolve) => {
    req.once("data", () => {
      resolve(INVALID);
    });
    req.once("end", () => {
      resolve(EMPTY);
    });
    req.once("close", () => {
      resolve(ABORTED);
    });
  });
}

function isChunked(req: IncomingMessage): boolean {
  return req.headers["transfer-encoding"] !== undefined;
}

function contentLength(req: IncomingMessage): number {
  return Number(req.headers["content-length"] ?? 0);
}

// A request that was read to its end is destroyed as well, hence the second check.
function isAborted(req: IncomingMessage): boolean {
  return req.destroyed && !req.readableEnded;
}

// express.json() uses a 5xx status for a misused stream, such as one with setEncoding() called on it.
function isServerFault(error: unknown): boolean {
  const status: unknown = typeof error === "object" && error !== null ? (error as { status?: unknown }).status : undefined;
  return typeof status === "number" && status >= 500;
}
