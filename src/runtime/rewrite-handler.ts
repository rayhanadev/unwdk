import { parseSync } from "oxc-parser";

interface NodeLike {
  type: string;
  start: number;
  end: number;
  // biome-ignore lint/suspicious/noExplicitAny: AST nodes
  [k: string]: any;
}

/**
 * Rewrite `step.run(<Identifier>, ...args)` → `step.run("<name>", ...args)` so
 * the evaluated source runs inside the WDK VM without needing outer-scope
 * bindings for step handles. Throws if a `step.run` call uses a first argument
 * that's neither a string literal nor a simple identifier (e.g. expression,
 * member access), since those cannot be statically resolved.
 *
 * Uses the oxc parser — same toolchain as the project's lint/format, and fast
 * enough to run on every createFunction call without user-visible latency.
 */
export function rewriteHandlerSource(src: string): string {
  // Wrap the source so oxc can parse a top-level expression. `preserveParens:
  // false` keeps the AST flat (no ParenthesizedExpression wrapper).
  const wrapped = `(${src})`;
  const { program, errors } = parseSync("unwdk-handler.ts", wrapped, {
    lang: "ts",
    sourceType: "script",
    preserveParens: false,
  });
  if (errors.length > 0) {
    throw new Error(
      `unwdk: failed to parse handler source — ${errors
        .map((e) => e.message)
        .join("; ")}`
    );
  }

  const edits: Array<{ start: number; end: number; replacement: string }> = [];

  walk(program as unknown as NodeLike, (node) => {
    if (node.type !== "CallExpression") return;
    const callee = node.callee as NodeLike;
    if (
      callee.type !== "MemberExpression" ||
      callee.computed ||
      callee.object.type !== "Identifier" ||
      callee.object.name !== "step" ||
      callee.property.type !== "Identifier" ||
      callee.property.name !== "run"
    ) {
      return;
    }
    const args = node.arguments as NodeLike[];
    if (args.length === 0) return;
    const first = args[0]!;
    if (first.type === "Literal" || first.type === "TemplateLiteral") {
      // Already a string id — leave it.
      return;
    }
    if (first.type === "Identifier") {
      edits.push({
        start: first.start,
        end: first.end,
        replacement: JSON.stringify(first.name),
      });
      return;
    }
    throw new Error(
      `unwdk: step.run's first argument at offset ${first.start} is a ${first.type}; ` +
        `use a string id ("my-step") or a handle identifier (myStep) instead.`
    );
  });

  if (edits.length === 0) return src;

  // Apply edits back-to-front in the wrapped source, then strip the wrapping parens.
  edits.sort((a, b) => b.start - a.start);
  let out = wrapped;
  for (const e of edits) {
    out = out.slice(0, e.start) + e.replacement + out.slice(e.end);
  }
  return out.slice(1, -1);
}

function walk(node: NodeLike, visit: (node: NodeLike) => void): void {
  if (!node || typeof node !== "object") return;
  visit(node);
  for (const key of Object.keys(node)) {
    if (key === "start" || key === "end" || key === "loc" || key === "range" || key === "type") {
      continue;
    }
    const child = node[key];
    if (Array.isArray(child)) {
      for (const c of child) {
        if (c && typeof c === "object" && typeof c.type === "string") walk(c, visit);
      }
    } else if (child && typeof child === "object" && typeof child.type === "string") {
      walk(child, visit);
    }
  }
}
