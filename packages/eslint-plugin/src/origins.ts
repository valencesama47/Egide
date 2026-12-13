import type { Rule, Scope, SourceCode } from "eslint";

// ESLint does not re-export the ESTree types it is written with.
export type Node = Exclude<Rule.Node, { type: "Program" }>;
export type NodeOf<T extends Node["type"]> = Extract<Node, { type: T }>;
export type Call = NodeOf<"CallExpression"> | NodeOf<"NewExpression">;
export type FunctionNode = NodeOf<"FunctionDeclaration"> | NodeOf<"FunctionExpression"> | NodeOf<"ArrowFunctionExpression">;
export type AnyNode = Parameters<SourceCode["getScope"]>[0];

interface Module {
  readonly type: "module";
  readonly source: string;
}

/** A property of something declared elsewhere, such as `handlers.health` or a named import. */
interface Member {
  readonly type: "member";
  readonly object: Origin;
  readonly name: string;
}

/** `this`, or the object that holds the undeclared variables. */
interface Holder {
  readonly type: "this" | "global";
}

/**
 * Where a value comes from: the expression that creates it, or the variable when the file does not
 * show its value. Two uses of one value have the same origin, compared with ===.
 */
export type Origin = Node | Module | Member | Holder | Scope.Variable;

/** What the tracker has to know about the values it follows. */
export interface Knowledge {
  /** The expression whose value the call returns, such as `app` for `app.use(cors())`. */
  readonly returnedBy: (call: Call) => AnyNode | undefined;
  /** True when the type annotation says enough about a variable whose value is not known. */
  readonly isDeclared: (variable: Scope.Variable) => boolean;
  readonly kindOf: (origin: Origin) => string | undefined;
}

export interface Tracker {
  /** Several origins when the value depends on the path taken. Empty for a value defined by itself. */
  readonly originsOf: (expression: AnyNode) => readonly Origin[];
  /** The name of the property read by a member expression, when it is written in the file. */
  readonly memberName: (expression: Omit<NodeOf<"MemberExpression">, "parent">) => string | undefined;
  readonly textOf: (expression: AnyNode) => string | undefined;
}

const THIS: Holder = { type: "this" };
const GLOBAL: Holder = { type: "global" };
const TS_WRAPPERS: ReadonlySet<string> = new Set([
  "TSAsExpression",
  "TSInstantiationExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
]);

export function isNode(origin: Origin): origin is Node {
  return "type" in origin && origin.type !== "module" && origin.type !== "member" && origin.type !== "this" && origin.type !== "global";
}

export function isVariable(origin: Origin): origin is Scope.Variable {
  return !("type" in origin);
}

export function isFunction(origin: Origin): origin is FunctionNode {
  return (
    isNode(origin) &&
    (origin.type === "FunctionDeclaration" || origin.type === "FunctionExpression" || origin.type === "ArrowFunctionExpression")
  );
}

/** True for a value that the file may get from anywhere, such as a parameter, a loop variable or `this.handler`. */
export function isUnresolved(origin: Origin): boolean {
  if (isVariable(origin)) {
    return true;
  }
  // A list or an object literal, when the file does not show which of its items is read.
  const isLiteral = origin.type === "ArrayExpression" || origin.type === "ObjectExpression";
  return isLiteral || origin.type === "this" || (origin.type === "member" && isUnresolved(origin.object));
}

/** Like every(), but false for an empty list: no origin means that nothing is known. */
export function all(origins: readonly Origin[], test: (origin: Origin) => boolean): boolean {
  return origins.length > 0 && origins.every(test);
}

/** The values returned by each function of the file. */
export type Returns = ReadonlyMap<AnyNode, readonly AnyNode[]>;

export function createTracker(sourceCode: SourceCode, returns: Returns, knowledge: Knowledge): Tracker {
  const variables = new Map<AnyNode, Scope.Variable>();
  for (const { references } of sourceCode.scopeManager.scopes) {
    for (const { identifier, resolved } of references) {
      if (resolved !== null) {
        variables.set(identifier as AnyNode, resolved);
      }
    }
  }
  const found = new Map<AnyNode | Scope.Variable, readonly Origin[]>();
  const modules = new Map<string, Module>();
  const members = new Map<Origin, Map<string, Member>>();
  const reading = new Set<Origin>();

  /** The empty list stands in while the origins are computed, for a value defined by itself. */
  function remember(key: AnyNode | Scope.Variable, find: () => readonly Origin[]): readonly Origin[] {
    const known = found.get(key);
    if (known !== undefined) {
      return known;
    }
    found.set(key, []);
    const origins = [...new Set(find())];
    if (origins.length === 0) {
      // Not cached: the value depends on one that is still being computed.
      found.delete(key);
    } else {
      found.set(key, origins);
    }
    return origins;
  }

  function originsOf(expression: AnyNode): readonly Origin[] {
    const node = unwrap(expression);
    return remember(node, () => findOrigins(node));
  }

  function findOrigins(node: Node): readonly Origin[] {
    switch (node.type) {
      case "Identifier": {
        const variable = variables.get(node);
        return variable === undefined ? [memberNamed(GLOBAL, node.name)] : originsOfVariable(variable);
      }
      case "ThisExpression":
        return [THIS];
      case "AssignmentExpression":
        return node.operator === "=" ? originsOf(node.right) : [node];
      case "ConditionalExpression":
        return [...originsOf(node.consequent), ...originsOf(node.alternate)];
      case "MemberExpression":
        return originsOfProperty(node.object, memberName(node) ?? "[computed]");
      case "CallExpression":
      case "NewExpression":
        return originsOfCall(node);
      default:
        return [node];
    }
  }

  function originsOfCall(call: Call): readonly Origin[] {
    const required = requiredModule(call);
    if (required !== undefined) {
      return [moduleNamed(required)];
    }
    const returned = knowledge.returnedBy(call);
    if (returned !== undefined) {
      return originsOf(returned);
    }
    const callees = originsOf(call.callee);
    const [callee] = callees;
    const isLocal = callees.length === 1 && callee !== undefined && isFunction(callee) && callee.async !== true;
    const origins = isLocal ? (returns.get(callee) ?? []).flatMap(originsOf) : [];
    return origins.length === 0 ? [call] : origins;
  }

  function requiredModule({ callee, arguments: [source] }: Call): string | undefined {
    const isRequire = callee.type === "Identifier" && callee.name === "require" && (variables.get(callee)?.defs.length ?? 0) === 0;
    return isRequire && source !== undefined ? textOf(source) : undefined;
  }

  function originsOfVariable(variable: Scope.Variable): readonly Origin[] {
    return remember(variable, () => {
      const [definition] = variable.defs;
      if (definition?.type === "ImportBinding") {
        return [importOrigin(definition.node)];
      }
      if (definition?.type === "FunctionName") {
        return [definition.node as FunctionNode];
      }
      if (variable.defs.some(({ type }) => type !== "Variable")) {
        return [variable];
      }
      const writes = variable.references.filter((reference) => reference.isWrite() && !isNull(reference.writeExpr));
      const origins = writes.flatMap((write) => originsOfWrite(write) ?? [variable]);
      const isOpaque = origins.length === 0 || (knowledge.isDeclared(variable) && origins.some((origin) => knowledge.kindOf(origin) === undefined));
      return isOpaque ? [variable] : origins;
    });
  }

  function importOrigin(node: AnyNode | { type: "TSImportEqualsDeclaration" }): Origin {
    // `import express = require("express")` is an ImportBinding too.
    if (node.type === "TSImportEqualsDeclaration") {
      const { moduleReference } = node as unknown as { moduleReference: { expression?: AnyNode } };
      const source = moduleReference.expression === undefined ? undefined : textOf(moduleReference.expression);
      return source === undefined ? (node as unknown as Node) : moduleNamed(source);
    }
    const specifier = node as NodeOf<"ImportSpecifier"> | NodeOf<"ImportDefaultSpecifier"> | NodeOf<"ImportNamespaceSpecifier">;
    const module = moduleNamed(String((specifier.parent as NodeOf<"ImportDeclaration">).source.value));
    if (specifier.type === "ImportNamespaceSpecifier") {
      return module;
    }
    return memberNamed(module, specifier.type === "ImportSpecifier" ? (nameOf(specifier.imported) ?? "") : "default");
  }

  /** Undefined when the write is not a plain assignment, such as `app ??= x` or a loop variable. */
  function originsOfWrite({ identifier, writeExpr }: Scope.Reference): readonly Origin[] | undefined {
    const target = identifier as Node;
    const { parent } = target;
    if (writeExpr === undefined || writeExpr === null) {
      return undefined;
    }
    if (isAssigned(target, writeExpr)) {
      return originsOf(writeExpr);
    }
    if (parent.type === "Property" && parent.value === target && isAssigned(parent.parent as Node, writeExpr)) {
      const name = parent.computed ? undefined : nameOf(parent.key);
      return name === undefined ? undefined : originsOfProperty(writeExpr, name);
    }
    return undefined;
  }

  function originsOfProperty(object: AnyNode, name: string): readonly Origin[] {
    return originsOf(object).flatMap((origin) => {
      if (name === "router" && knowledge.kindOf(origin) === "app") {
        return [origin];
      }
      const value = isNode(origin) && origin.type === "ObjectExpression" ? valueIn(origin, name) : undefined;
      return value === undefined ? [memberNamed(origin, name)] : originsOf(value);
    });
  }

  function valueIn({ properties }: NodeOf<"ObjectExpression">, name: string): AnyNode | undefined {
    const entry = properties.find(
      (property) => property.type === "Property" && !property.computed && nameOf(property.key as AnyNode) === name,
    );
    return entry?.type === "Property" ? entry.value : undefined;
  }

  function moduleNamed(source: string): Module {
    const module = modules.get(source) ?? { type: "module", source };
    modules.set(source, module);
    return module;
  }

  function memberNamed(object: Origin, name: string): Member {
    const known = members.get(object) ?? new Map<string, Member>();
    const member = known.get(name) ?? { type: "member", object, name };
    members.set(object, known.set(name, member));
    return member;
  }

  function memberName({ computed, property }: Omit<NodeOf<"MemberExpression">, "parent">): string | undefined {
    if (property.type === "PrivateIdentifier") {
      return `#${property.name}`;
    }
    return computed ? textOf(property) : nameOf(property);
  }

  function textOf(expression: AnyNode): string | undefined {
    const origins = originsOf(expression);
    const [origin] = origins;
    if (origins.length !== 1 || origin === undefined || !isNode(origin) || reading.has(origin)) {
      return undefined;
    }
    reading.add(origin);
    const text = textOfNode(origin);
    reading.delete(origin);
    return text;
  }

  function textOfNode(origin: Node): string | undefined {
    switch (origin.type) {
      case "Literal":
        return typeof origin.value === "string" || typeof origin.value === "number" ? String(origin.value) : undefined;
      case "TemplateLiteral": {
        const values = origin.expressions.map(textOf);
        return values.includes(undefined)
          ? undefined
          : origin.quasis.map(({ value }, index) => `${value.cooked ?? ""}${values[index] ?? ""}`).join("");
      }
      case "BinaryExpression": {
        const [left, right] = [origin.left, origin.right].map((side) => textOf(side as AnyNode));
        return origin.operator === "+" && left !== undefined && right !== undefined ? `${left}${right}` : undefined;
      }
      default:
        return undefined;
    }
  }

  return { originsOf, memberName, textOf };
}

/** `let app = null` says nothing of the value that app gets later. */
function isNull(value: AnyNode | null | undefined): boolean {
  return value?.type === "Literal" && value.raw === "null";
}

function isAssigned(target: Node, value: AnyNode): boolean {
  const { parent } = target;
  return (
    (parent.type === "VariableDeclarator" && parent.id === target && parent.init === value) ||
    (parent.type === "AssignmentExpression" && parent.operator === "=" && parent.left === target && parent.right === value)
  );
}

function unwrap(expression: AnyNode): Node {
  let node = expression as Node | { type: string; expression: Node };
  while (TS_WRAPPERS.has(node.type) || node.type === "ChainExpression") {
    node = (node as { expression: Node }).expression;
  }
  return node as Node;
}

/** The name of a property key or of an import specifier. */
function nameOf(key: AnyNode): string | undefined {
  return key.type === "Identifier" ? key.name : key.type === "Literal" ? String(key.value) : undefined;
}
