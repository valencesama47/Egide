import type { IncomingMessage, ServerResponse } from "node:http";
import { errorOutcome, type Outcome } from "@egide-js/core/adapter";
import { announcesBody } from "./body.js";

const STATUSES_WITHOUT_LENGTH: ReadonlySet<number> = new Set([204, 304]);

// Other middleware may have set them already (a session cookie, the Vary: Origin of cors), and both
// values count.
const APPENDED_HEADERS: ReadonlySet<string> = new Set(["set-cookie", "vary"]);

// Set by a middleware for the response it expected, not for the error sent in its place: with its
// Cache-Control: public, a shared cache would serve one client's 429 to everybody. A Trailer or
// Transfer-Encoding may also be what made the first write fail. Set-Cookie stays: it goes with state
// already changed on the server, such as a renewed session id, which the client would lose.
const STALE_HEADERS = [
  "Accept-Ranges",
  "Cache-Control",
  "Content-Disposition",
  "Content-Encoding",
  "Content-Language",
  "Content-Location",
  "Content-Range",
  "ETag",
  "Expires",
  "Last-Modified",
  "Pragma",
  "Trailer",
  "Transfer-Encoding",
];

/**
 * Writes the outcome with plain Node calls: res.json() would add an ETag and honor app settings, and
 * every 404 must carry the same bytes. Does nothing when the client left or when another middleware,
 * such as a timeout, already answered. Throws when the response was started but not finished, or when
 * a header set by a middleware makes Node refuse the write.
 */
export function sendOutcome(req: IncomingMessage, res: ServerResponse, outcome: Outcome): void {
  if (res.writableEnded || res.destroyed) {
    return;
  }
  if (res.headersSent) {
    throw new Error("egide: a middleware started the response without ending it");
  }
  const { status, headers, body } = outcome;
  res.statusCode = status;
  if (status >= 400) {
    for (const name of STALE_HEADERS) {
      res.removeHeader(name);
    }
  }
  for (const [name, value] of Object.entries(headers)) {
    if (APPENDED_HEADERS.has(name.toLowerCase())) {
      res.appendHeader(name, value);
    } else {
      res.setHeader(name, value);
    }
  }
  if (body === undefined && !STATUSES_WITHOUT_LENGTH.has(status)) {
    // Node adds it on its own for GET but not for HEAD, and the two must have the same headers.
    res.setHeader("Content-Length", "0");
  }
  if (leavesBodyUnread(req, status)) {
    res.setHeader("Connection", "close");
  }
  if (body === undefined || req.method === "HEAD") {
    res.end();
  } else {
    res.end(body);
  }
}

/**
 * The canonical 500 of the error handler. Once the response is started, only cutting the connection
 * tells the client that it is incomplete.
 */
export function sendFailure(req: IncomingMessage, res: ServerResponse): void {
  if (res.writableEnded) {
    return;
  }
  if (res.headersSent) {
    req.socket.destroy();
    return;
  }
  sendOutcome(req, res, errorOutcome("internal"));
}

// On a kept-alive connection Node reads the rest of the body, however long, before the next request.
// A 404 is left alone: the header would tell a refusal, sent after the body is read, from an unknown route.
function leavesBodyUnread(req: IncomingMessage, status: number): boolean {
  return status !== 404 && announcesBody(req) && !req.complete;
}
