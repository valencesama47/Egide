import { isErrorHandler, isRegistrar, type ExpressObjects } from "./express.js";
import { isUnresolved, type Node, type Origin } from "./origins.js";
import type { Registration } from "./registrations.js";

export interface Problem {
  readonly registration: Registration;
  readonly node: Node;
}

/** The routes and static files that the startup check would refuse. */
export function findUnguarded(
  registrations: readonly Registration[],
  { itemsOf, kindOf }: ExpressObjects,
  marked: ReadonlySet<Origin>,
): Problem[] {
  /** Where each app and router of the file is mounted. */
  const mounts = new Map<Origin, Registration[]>();
  for (const registration of registrations) {
    for (const origin of registration.handlers.flatMap(itemsOf)) {
      if (isRegistrar(kindOf(origin))) {
        mounts.set(origin, [...(mounts.get(origin) ?? []), registration]);
      }
    }
  }

  function findIn(registration: Registration): Problem[] {
    const { owners, handlers, verb, listed, node } = registration;
    if (listed || owners.some((owner) => isVouched(owner))) {
      return [];
    }
    if (verb !== undefined) {
      const isAccepted = handlers.flatMap(itemsOf).every(isAcceptedHandler);
      return isAccepted ? [] : [{ registration, node }];
    }
    return handlers
      .filter((handler) => itemsOf(handler).some((origin) => kindOf(origin) === "static" && !marked.has(origin)))
      .map((handler) => ({ registration, node: handler as Node }));
  }

  /** True when the startup check does not look at what the app or router holds. */
  function isVouched(owner: Origin, visited: readonly Origin[] = []): boolean {
    // egide.unguarded() throws for a sub-app.
    if (marked.has(owner) && kindOf(owner) !== "app") {
      return true;
    }
    const places = visited.includes(owner) ? [] : (mounts.get(owner) ?? []);
    const isAboveVouched = (above: Origin): boolean => isVouched(above, [...visited, owner]);
    return places.length > 0 && places.every(({ listed, owners }) => listed || owners.some(isAboveVouched));
  }

  function isAcceptedHandler(handler: Origin): boolean {
    return marked.has(handler) || isErrorHandler(handler) || isUnresolved(handler);
  }

  return registrations.flatMap(findIn);
}
