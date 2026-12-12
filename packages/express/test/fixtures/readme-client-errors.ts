import type { ErrorRequestHandler } from "express";

export const clientErrors: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  const status = error instanceof Error && "status" in error ? error.status : undefined;
  if (typeof status === "number" && status >= 400 && status < 500 && !res.headersSent) {
    res.status(status).json({ error: "bad_request" });
  } else {
    next(error);
  }
};
