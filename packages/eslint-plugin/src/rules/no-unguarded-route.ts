import type { Rule } from "eslint";
import { createAllowList, ENTRY_SCHEMA, isEntry } from "../allow.js";
import { createExpressObjects } from "../express.js";
import { findMarks } from "../marks.js";
import { isFunction, type AnyNode, type NodeOf } from "../origins.js";
import { readRegistrations } from "../registrations.js";
import { findUnguarded, type Problem } from "../unguarded.js";

interface Options {
  readonly allow?: readonly string[];
}

const noUnguardedRoute: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description: "disallow Express routes and static files outside of Egide guards",
      recommended: true,
      url: "https://github.com/valencesama47/Egide/tree/main/packages/eslint-plugin#no-unguarded-route",
    },
    schema: [
      {
        type: "object",
        properties: { allow: { type: "array", items: ENTRY_SCHEMA } },
        additionalProperties: false,
      },
    ],
    messages: {
      route: "{{route}} is not guarded. Declare it with egide.guard(), or mark each handler with egide.unguarded().",
      listableRoute:
        '{{route}} is not guarded. Declare it with egide.guard(), list "{{route}}" in allowUnguarded and in the allow option of this rule, or mark each handler with egide.unguarded().',
      staticFiles: "Static files are not guarded. Mark them with egide.unguarded().",
      listableStaticFiles:
        'Static files are not guarded. List "{{entry}}" in allowUnguarded and in the allow option of this rule, or mark them with egide.unguarded().',
    },
  },

  create(context) {
    const { allow = [] } = (context.options[0] ?? {}) as Options;
    const calls: NodeOf<"CallExpression">[] = [];
    const returns = new Map<AnyNode, AnyNode[]>();

    return {
      CallExpression(node) {
        calls.push(node);
      },
      ReturnStatement(node) {
        const owner = enclosingFunction(node);
        returns.set(owner, [...(returns.get(owner) ?? []), ...(node.argument ? [node.argument] : [])]);
      },
      ArrowFunctionExpression(node) {
        if (node.body.type !== "BlockStatement") {
          returns.set(node, [node.body]);
        }
      },
      // Marks and mounts may come after the routes they cover.
      "Program:exit"() {
        const objects = createExpressObjects(context.sourceCode, returns);
        const registrations = readRegistrations(calls, objects, createAllowList(allow));
        for (const problem of findUnguarded(registrations, objects, findMarks(calls, objects))) {
          context.report(describe(problem));
        }
      },
    };
  },
};

export default noUnguardedRoute;

function describe({ registration: { verb, path, takesEntries }, node }: Problem): Rule.ReportDescriptor {
  const text = typeof path === "object" ? path.text : undefined;
  if (verb === undefined) {
    const entry = `${text?.replace(/\/+$/, "") ?? ""}/*`;
    return { node, messageId: takesEntries && isEntry(entry) ? "listableStaticFiles" : "staticFiles", data: { entry } };
  }
  const method = verb.toUpperCase();
  const route = text === undefined ? `This ${method} route` : `${method} ${text}`;
  return { node, messageId: takesEntries && isEntry(route) ? "listableRoute" : "route", data: { route } };
}

function enclosingFunction(node: Rule.Node): Rule.Node {
  let current = node;
  while (current.parent !== null && !isFunction(current)) {
    current = current.parent;
  }
  return current;
}
