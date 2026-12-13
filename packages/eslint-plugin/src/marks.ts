import type { ExpressObjects } from "./express.js";
import { all, isFunction, isVariable, type AnyNode, type NodeOf, type Origin } from "./origins.js";

/** What the file passes to egide.unguarded(), directly or as the items of a list. */
export function findMarks(calls: readonly NodeOf<"CallExpression">[], objects: ExpressObjects): ReadonlySet<Origin> {
  const { originsOf, itemsOf, memberName, isMarker } = objects;
  const marked = new Set(
    calls
      .filter(({ callee }) => all(originsOf(callee), isMarker))
      .flatMap(({ arguments: [handler] }) => (handler === undefined ? [] : originsOf(handler))),
  );
  const variables = [...marked].filter(isVariable);
  const parameters = new Set<AnyNode | undefined>(variables.flatMap(({ identifiers }) => identifiers));
  const marks = (fn: Origin): boolean => isMarker(fn) || (isFunction(fn) && parameters.has(fn.params[0]));

  // for (const handler of list) egide.unguarded(handler);
  for (const { defs: [definition] } of variables) {
    const loop = definition?.type === "Variable" ? (definition.parent as NodeOf<"VariableDeclaration">).parent : undefined;
    if (loop?.type === "ForOfStatement") {
      itemsOf(loop.right).forEach((item) => marked.add(item));
    }
  }
  // list.forEach(egide.unguarded), or the list that map() returns.
  for (const call of calls) {
    const { callee, arguments: [callback] } = call;
    if (callee.type !== "MemberExpression" || callback === undefined) {
      continue;
    }
    const name = memberName(callee);
    if ((name === "map" || name === "forEach") && all(originsOf(callback), marks)) {
      [call, ...itemsOf(callee.object)].forEach((item) => marked.add(item));
    }
  }
  return marked;
}
