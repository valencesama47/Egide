import type { LogEvent } from "@egide-js/core";

interface Reporter {
  captureException: (error: unknown) => void;
}

export function createLog(reporter: Reporter): (event: LogEvent) => void {
  return (event) => {
    if (event.type === "internal.error" || event.type === "app.error") {
      reporter.captureException(event.error);
    } else {
      process.stdout.write(`${JSON.stringify(event)}\n`);
    }
  };
}
