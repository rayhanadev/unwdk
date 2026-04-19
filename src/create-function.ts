import { registerStepFunction } from "@workflow/core/private";
import { __clearClasses, listRegisteredClasses } from "./class-serde.js";
import { rewriteHandlerSource } from "./runtime/rewrite-handler.js";
import type {
  AnyEventType,
  CreateFunctionOptions,
  HandlerContext,
  InferTriggerEvent,
  StepHandle,
  Trigger,
  UnwdkFunction,
} from "./types.js";

// -------------------------------------------------------------------------
// ID conventions — match WDK's `{kind}//{module}//{name}` shape.
// -------------------------------------------------------------------------

const fnModule = (fnId: string) => `unwdk/${fnId}`;
const STEP_MODULE = "unwdk/module";

/** @internal */
export const WORKFLOW_ID_PREFIX = "workflow//";
/** @internal */
export const STEP_ID_PREFIX = "step//";

/** @internal */
export const workflowIdFor = (fnId: string) => `${WORKFLOW_ID_PREFIX}${fnModule(fnId)}`;
/** @internal */
export const stepIdFor = (stepId: string) => `${STEP_ID_PREFIX}${STEP_MODULE}//${stepId}`;

// -------------------------------------------------------------------------
// Registries
// -------------------------------------------------------------------------

// biome-ignore lint/suspicious/noExplicitAny: heterogeneous
const functionRegistry = new Map<string, UnwdkFunction<any, any>>();
const stepRegistry = new Map<string, StepHandle>();

/** @internal */
export function registerUnwdkFunction(fn: UnwdkFunction): void {
  if (functionRegistry.has(fn.id)) {
    throw new Error(
      `unwdk: duplicate function id "${fn.id}". Every createFunction call needs a unique id.`,
    );
  }
  functionRegistry.set(fn.id, fn);
}

/** @internal */
export function getUnwdkFunction(id: string): UnwdkFunction | undefined {
  return functionRegistry.get(id);
}

/** @internal */
export function listUnwdkFunctions(): readonly UnwdkFunction[] {
  return Array.from(functionRegistry.values());
}

/**
 * Map of userStepId → full WDK step id, for injection into workflow code.
 * @internal
 */
export function stepIdMap(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [userId, handle] of stepRegistry) {
    out[userId] = handle.__unwdkStepId;
  }
  return out;
}

/** @internal — test-only reset */
export function __clearRegistry(): void {
  functionRegistry.clear();
  stepRegistry.clear();
  __clearClasses();
}

// -------------------------------------------------------------------------
// unwdk.step — module-level step handle
// -------------------------------------------------------------------------

/** @internal — used by `Unwdk.step`. */
export function defineStep<Args extends readonly unknown[], Result>(
  stepId: string,
  fn: (...args: Args) => Promise<Result>,
  opts?: { maxRetries?: number },
): StepHandle<Args, Result> {
  if (!stepId || typeof stepId !== "string") {
    throw new TypeError(`unwdk.step: id must be a non-empty string (got ${typeof stepId})`);
  }
  if (stepRegistry.has(stepId)) {
    throw new Error(
      `unwdk: duplicate step id "${stepId}". Each unwdk.step() must have a unique id.`,
    );
  }
  const fullId = stepIdFor(stepId);
  const stepFn = fn as unknown as ((...args: Args) => Promise<Result>) & { maxRetries?: number };
  if (opts?.maxRetries !== undefined) stepFn.maxRetries = opts.maxRetries;
  registerStepFunction(fullId, stepFn as never);
  const handle: StepHandle<Args, Result> = { __unwdkStepId: fullId };
  stepRegistry.set(stepId, handle);
  return handle;
}

// -------------------------------------------------------------------------
// createFunction
// -------------------------------------------------------------------------

/** @internal — used by `Unwdk.createFunction`. */
export function createFunction<
  T extends Trigger,
  E extends AnyEventType | undefined = InferTriggerEvent<T> extends AnyEventType
    ? InferTriggerEvent<T>
    : undefined,
  R = unknown,
>(
  opts: CreateFunctionOptions<T>,
  handler: (ctx: HandlerContext<E extends AnyEventType ? E : AnyEventType>) => Promise<R>,
): UnwdkFunction<T, R> {
  if (!opts.id) throw new TypeError("unwdk.createFunction: options.id is required");
  if (!opts.trigger) throw new TypeError("unwdk.createFunction: options.trigger is required");

  const fnId = opts.id;
  const workflowId = workflowIdFor(fnId);
  // Rewrite `step.run(handle, …)` → `step.run("handle-name", …)` so the VM
  // can resolve the step without access to the outer lexical scope.
  const handlerSrc = rewriteHandlerSource(handler.toString());

  const unwdkFn: UnwdkFunction<T, R> = {
    id: fnId,
    name: opts.name ?? fnId,
    trigger: opts.trigger,
    workflowId,
    __unwdk: {
      handler: handler as never,
      opts,
      handlerSrc,
    },
  };

  registerUnwdkFunction(unwdkFn);
  return unwdkFn;
}

// -------------------------------------------------------------------------
// Workflow-bundle synthesis (called by serve() with the full step map)
// -------------------------------------------------------------------------

/**
 * Build the combined workflow source string that @workflow/core's
 * workflowEntrypoint evaluates inside its VM. Called at serve() time so we
 * have the complete `unwdk.step()` registry to inject into the bundle.
 *
 * The generated code:
 *   1. Seeds a per-VM step-id map keyed by user-supplied name.
 *   2. For each registered function, inserts its handler under a workflow id
 *      in `__private_workflows`.
 *   3. Provides a step proxy that handles both `step.run(handle, ...)` and
 *      `step.run("name", ...)`, plus sleep/waitForEvent.
 *
 * @internal
 */
export function buildWorkflowBundle(fns: readonly UnwdkFunction[]): string {
  const classRegistrations = listRegisteredClasses()
    .map(
      (c) => `
(function unwdkRegisterClass_${safeIdent(c.classId)}() {
  var WORKFLOW_SERIALIZE      = Symbol.for("workflow-serialize");
  var WORKFLOW_DESERIALIZE    = Symbol.for("workflow-deserialize");
  var WORKFLOW_CLASS_REGISTRY = Symbol.for("workflow-class-registry");
  globalThis[WORKFLOW_CLASS_REGISTRY] = globalThis[WORKFLOW_CLASS_REGISTRY] || new Map();
  var cls = (${c.source});
  Object.defineProperty(cls, 'classId', { value: ${JSON.stringify(c.classId)}, writable: false, enumerable: false, configurable: true });
  globalThis[WORKFLOW_CLASS_REGISTRY].set(${JSON.stringify(c.classId)}, cls);
})();
`
    )
    .join("");

  const prelude = `
globalThis.__private_workflows ??= new Map();
globalThis.__unwdk_step_ids = ${JSON.stringify(stepIdMap())};
${classRegistrations}
globalThis.__unwdk_build_step = function __unwdk_build_step() {
  var WORKFLOW_USE_STEP    = Symbol.for("WORKFLOW_USE_STEP");
  var WORKFLOW_SLEEP       = Symbol.for("WORKFLOW_SLEEP");
  var WORKFLOW_CREATE_HOOK = Symbol.for("WORKFLOW_CREATE_HOOK");
  var stepIds = globalThis.__unwdk_step_ids || {};
  return {
    run: function(idOrHandle) {
      var stepId;
      if (typeof idOrHandle === "string") {
        stepId = stepIds[idOrHandle];
        if (!stepId) {
          throw new Error(
            'unwdk: step "' + idOrHandle + '" is not registered. ' +
            'Call unwdk.step("' + idOrHandle + '", fn) at module level before using it in step.run().'
          );
        }
      } else if (idOrHandle && typeof idOrHandle.__unwdkStepId === "string") {
        stepId = idOrHandle.__unwdkStepId;
      } else {
        throw new TypeError(
          "unwdk: step.run expects a string id or an unwdk.step() handle as the first argument"
        );
      }
      var args = Array.prototype.slice.call(arguments, 1);
      var useStep = globalThis[WORKFLOW_USE_STEP];
      var stepFn = useStep(stepId, null);
      return stepFn.apply(null, args);
    },
    sleep: function(_id, duration) {
      return globalThis[WORKFLOW_SLEEP](duration);
    },
    sleepUntil: function(_id, date) {
      return globalThis[WORKFLOW_SLEEP](date);
    },
    waitForEvent: function(_id, opts) {
      return globalThis[WORKFLOW_CREATE_HOOK](opts || {});
    },
    waitForWebhook: function(_id, opts) {
      var hookOpts = Object.assign({}, opts || {}, { isWebhook: true });
      return globalThis[WORKFLOW_CREATE_HOOK](hookOpts);
    },
  };
};
`;

  const bodies = fns
    .map((fn) => {
      const { workflowId } = fn;
      const { handlerSrc } = fn.__unwdk;
      return `
(function unwdkRegister_${safeIdent(fn.id)}() {
  var WORKFLOW_CONTEXT = Symbol.for("WORKFLOW_CONTEXT");
  var handler = (${handlerSrc});
  globalThis.__private_workflows.set(${JSON.stringify(workflowId)}, async function unwdkWorkflow(event) {
    var step = globalThis.__unwdk_build_step();
    var ctx = globalThis[WORKFLOW_CONTEXT] || {};
    return handler({
      event: event,
      step: step,
      runId: ctx.workflowRunId,
      attempt: 0,
    });
  });
})();
`;
    })
    .join("\n");

  return prelude + "\n" + bodies;
}

function safeIdent(s: string): string {
  return s.replace(/[^A-Za-z0-9_]/g, "_");
}
