import { METHODS } from "node:http";
import type { AllowList, Path } from "./allow.js";
import { isRegistrar, isVerb, type ExpressObjects } from "./express.js";
import { all, isNode, type Node, type NodeOf, type Origin } from "./origins.js";

type Argument = NodeOf<"CallExpression">["arguments"][number];

/** A call to use() or to a route method. */
export interface Registration {
  /** The app or router, or several when it depends on the path taken. */
  readonly owners: readonly Origin[];
  readonly handlers: readonly Argument[];
  /** Undefined for use(). */
  readonly verb: string | undefined;
  readonly path: Path;
  /** False on a router, where the entries of allowUnguarded do not apply. */
  readonly takesEntries: boolean;
  /** True when an entry covers it, or may cover it. */
  readonly listed: boolean;
  /** The name of the method, which is on the line to look at in a chain of calls. */
  readonly node: Node;
}

export function readRegistrations(
  calls: readonly NodeOf<"CallExpression">[],
  { originsOf, itemsOf, kindOf, memberName, textOf }: ExpressObjects,
  allowed: AllowList,
): Registration[] {
  function read({ callee, arguments: args }: NodeOf<"CallExpression">): Registration | undefined {
    const name = callee.type === "MemberExpression" ? memberName(callee) : undefined;
    if (callee.type !== "MemberExpression" || name === undefined || !(isVerb(name) || name === "use")) {
      return undefined;
    }
    const objects = originsOf(callee.object);
    const routes = (all(objects, (object) => kindOf(object) === "route") ? objects : []) as readonly NodeOf<"CallExpression">[];
    const [route] = routes;
    const owners =
      route === undefined ? objects : routes.flatMap((each) => originsOf((each.callee as NodeOf<"MemberExpression">).object));
    const [first] = route === undefined ? args : route.arguments;
    const hasPath = name !== "use" || (args.length > 1 && first !== undefined && !all(itemsOf(first), isExpressObject));
    const handlers = hasPath && route === undefined ? args.slice(1) : args;
    // app.get("setting") has no handler.
    if (handlers.length === 0 || !all(owners, (owner) => isRegistrar(kindOf(owner)))) {
      return undefined;
    }
    const path = hasPath ? pathOf(first) : { text: "/" };
    const takesEntries = owners.some((owner) => kindOf(owner) !== "router");
    // app.all() adds a handler for each method. route.all() adds one for "ALL", which no entry holds.
    const methods = name === "all" && route === undefined ? METHODS : [name.toUpperCase()];
    const listed = takesEntries && (name === "use" ? allowed.allowsMount(path) : allowed.allowsRoute(methods, path));
    const verb = name === "use" ? undefined : name;
    return { owners, handlers, verb, path, takesEntries, listed, node: callee.property as Node };
  }

  function isExpressObject(origin: Origin): boolean {
    return kindOf(origin) !== undefined;
  }

  function pathOf(argument: Argument | undefined): Path {
    if (argument === undefined || argument.type === "SpreadElement") {
      return "unknown";
    }
    const text = textOf(argument);
    if (text !== undefined) {
      return { text };
    }
    const isOther = (origin: Origin): boolean =>
      isNode(origin) && (origin.type === "ArrayExpression" || (origin.type === "Literal" && "regex" in origin));
    return all(originsOf(argument), isOther) ? "other" : "unknown";
  }

  return calls.flatMap((call) => read(call) ?? []);
}
