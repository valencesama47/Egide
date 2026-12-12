// One warning a minute at most: a fault that repeats would otherwise warn on every request.
const WARNING_INTERVAL_MS = 60_000;

/** Returns a function that emits the same process warning, throttled. */
export function createWarning(message: string, code: string): () => void {
  let lastWarningAt = -Infinity;
  return () => {
    const at = performance.now();
    if (at - lastWarningAt < WARNING_INTERVAL_MS) {
      return;
    }
    lastWarningAt = at;
    process.emitWarning(message, { code });
  };
}
