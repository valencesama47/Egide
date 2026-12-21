import { notFound, reply, type Reply, type NotFound } from "@egide-js/core";

export class NotFoundError extends Error {}
export class ConflictError extends Error {
  constructor(readonly code: "email_taken" | "already_member") {
    super(code);
  }
}

// Pass it to createEgide({ ..., mapError }).
export function mapError(error: unknown): Reply | NotFound | undefined {
  if (error instanceof NotFoundError) {
    return notFound();
  }
  if (error instanceof ConflictError) {
    return reply({ status: 409, body: { error: error.code } });
  }
  return undefined;
}
