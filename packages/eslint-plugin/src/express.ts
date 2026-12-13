import type { Scope, SourceCode } from "eslint";
import { METHODS } from "node:http";
import {
  all,
  createTracker,
  isFunction,
  isNode,
  isVariable,
  type AnyNode,
  type Call,
  type Node,
  type NodeOf,
  type Origin,
  type Returns,
  type Tracker,
} from "./origins.js";

/** "registrar" is an app or a router: IRouter is the type of both. "route" is what route(path) returns. */
export type Kind = "app" | "router" | "registrar" | "route" | "static";

export interface ExpressObjects extends Tracker {
  readonly kindOf: (origin: Origin) => Kind | undefined;
  /** True for the function egide.unguarded itself, under any name. */
  readonly isMarker: (origin: Origin) => boolean;
  /** The handlers given by an argument: Express accepts nested lists. */
  readonly itemsOf: (argument: AnyNode) => readonly Origin[];
}

interface TypeReference {
  readonly type: string;
  readonly types?: readonly TypeReference[];
  readonly typeName?: Node | { readonly type: "TSQualifiedName"; readonly left: Node; readonly right: NodeOf<"Identifier"> };
}

const VERBS: ReadonlySet<string> = new Set([...METHODS.map((method) => method.toLowerCase()), "all"]);
const DECLARED_KINDS: ReadonlyMap<string, Kind> = new Map([
  ["Express", "app"],
  ["Application", "app"],
  ["Router", "router"],
  ["IRouter", "registrar"],
]);
const CHAINED: ReadonlySet<string> = new Set(["use", "param"]);
const CHAINED_ON_APP: ReadonlySet<string> = new Set(["disable", "enable", "engine", "set"]);

export function isVerb(name: string): boolean {
  return VERBS.has(name);
}

export function isRegistrar(kind: Kind | undefined): boolean {
  return kind === "app" || kind === "router" || kind === "registrar";
}

/** True for the methods that return the object they are called on. */
function isChained(kind: Kind | undefined, method: string, argumentCount: number): boolean {
  if (kind === "route") {
    return isVerb(method);
  }
  const readsSetting = argumentCount < 2 && (method === "get" || method === "set");
  return (
    isRegistrar(kind) &&
    !readsSetting &&
    (isVerb(method) || CHAINED.has(method) || (kind === "app" && CHAINED_ON_APP.has(method)))
  );
}

export function createExpressObjects(sourceCode: SourceCode, returns: Returns): ExpressObjects {
  const tracker = createTracker(sourceCode, returns, {
    returnedBy,
    isDeclared: (variable) => declaredKind(variable) !== undefined,
    kindOf,
  });
  const visited = new Set<Origin>();

  function kindOf(origin: Origin): Kind | undefined {
    if (isVariable(origin)) {
      return declaredKind(origin);
    }
    if (!isNode(origin) || (origin.type !== "CallExpression" && origin.type !== "NewExpression")) {
      return undefined;
    }
    const { callee } = origin;
    const callees = tracker.originsOf(callee);
    if (all(callees, isExpress)) {
      return "app";
    }
    if (all(callees, (factory) => exportName(factory) === "Router")) {
      return "router";
    }
    if (all(callees, (factory) => exportName(factory) === "static")) {
      return "static";
    }
    if (callee.type !== "MemberExpression" || tracker.memberName(callee) !== "route" || visited.has(origin)) {
      return undefined;
    }
    // A variable can hold the route of its own former value.
    visited.add(origin);
    const isRoute = all(tracker.originsOf(callee.object), (object) => isRegistrar(kindOf(object)));
    visited.delete(origin);
    return isRoute ? "route" : undefined;
  }

  function returnedBy(call: Call): AnyNode | undefined {
    const { callee, arguments: args } = call;
    const [first] = args;
    if (call.type === "NewExpression") {
      return undefined;
    }
    if (first !== undefined && first.type !== "SpreadElement" && all(tracker.originsOf(callee), isMarker)) {
      return first;
    }
    if (callee.type !== "MemberExpression") {
      return undefined;
    }
    const name = tracker.memberName(callee) ?? "";
    return all(tracker.originsOf(callee.object), (object) => isChained(kindOf(object), name, args.length)) ? callee.object : undefined;
  }

  function declaredKind({ defs }: Scope.Variable): Kind | undefined {
    for (const { name } of defs) {
      const { typeAnnotation } = name as { typeAnnotation?: { typeAnnotation: TypeReference } };
      const kind = typeAnnotation && kindOfType(typeAnnotation.typeAnnotation);
      if (kind !== undefined) {
        return kind;
      }
    }
    return undefined;
  }

  function kindOfType({ typeName, types = [] }: TypeReference): Kind | undefined {
    const [type, ...others] = types.filter((each) => each.type !== "TSNullKeyword" && each.type !== "TSUndefinedKeyword");
    if (type !== undefined && others.length === 0) {
      return kindOfType(type);
    }
    if (typeName === undefined) {
      return undefined;
    }
    if (typeName.type === "TSQualifiedName") {
      return all(tracker.originsOf(typeName.left), isExpress) ? DECLARED_KINDS.get(typeName.right.name) : undefined;
    }
    const [origin] = tracker.originsOf(typeName);
    return DECLARED_KINDS.get((origin && exportName(origin)) ?? "");
  }

  function itemsOf(argument: AnyNode): readonly Origin[] {
    // Shared by the whole search: a list can hold its own former value.
    const expanded = new Set<Origin>();
    const expand = (item: AnyNode): readonly Origin[] =>
      tracker.originsOf(item.type === "SpreadElement" ? item.argument : item).flatMap((origin) => {
        if (!isNode(origin) || origin.type !== "ArrayExpression") {
          return [origin];
        }
        const elements = expanded.has(origin) ? [] : origin.elements;
        expanded.add(origin);
        return elements.flatMap((element) => (element === null ? [] : expand(element)));
      });
    return expand(argument);
  }

  return { ...tracker, kindOf, isMarker, itemsOf };
}

/** The default export and, in CommonJS, the module itself. */
function isExpress(origin: Origin): boolean {
  return "type" in origin && (origin.type === "module" ? origin.source === "express" : exportName(origin) === "default");
}

/** "Router" for express.Router, however it is imported. */
function exportName(origin: Origin): string | undefined {
  return "type" in origin && origin.type === "member" && isExpress(origin.object) ? origin.name : undefined;
}

function isMarker(origin: Origin): boolean {
  // The variable is a parameter, as in `({ unguarded }) => ...`.
  return (isVariable(origin) || origin.type === "member") && origin.name === "unguarded";
}

/** The router never calls a handler of four or more parameters for a request without error. */
export function isErrorHandler(origin: Origin): boolean {
  if (!isFunction(origin)) {
    return false;
  }
  const params = origin.params.filter((param) => param.type !== "Identifier" || param.name !== "this");
  const counted = params.findIndex(({ type }) => type === "AssignmentPattern" || type === "RestElement");
  return (counted === -1 ? params.length : counted) > 3;
}
