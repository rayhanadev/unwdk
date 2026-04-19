import { registerSerializationClass } from "@workflow/core/class-serialization";
import { WORKFLOW_DESERIALIZE, WORKFLOW_SERIALIZE } from "@workflow/serde";

/**
 * Shared registry so `buildWorkflowBundle` can inject classes into the workflow
 * VM too — keyed by the user-visible classId, valued by the full classId WDK
 * uses plus the source string of the class (from `cls.toString()`).
 *
 * @internal
 */
interface RegisteredClass {
  classId: string;
  source: string;
}

const classes = new Map<string, RegisteredClass>();

/** @internal */
export function listRegisteredClasses(): readonly RegisteredClass[] {
  return Array.from(classes.values());
}

/** @internal — test-only reset */
export function __clearClasses(): void {
  classes.clear();
}

/**
 * A class that participates in the workflow serde protocol. Must implement the
 * two static symbol methods — WDK's serializer calls `[WORKFLOW_SERIALIZE](instance)`
 * when writing to the event log, and `[WORKFLOW_DESERIALIZE](data)` when
 * hydrating it back in a step/workflow.
 */
export interface SerializableClass<Instance = unknown, Data = unknown> {
  new (...args: never[]): Instance;
  [WORKFLOW_SERIALIZE](instance: Instance): Data;
  [WORKFLOW_DESERIALIZE](data: Data): Instance;
  classId?: string;
}

/**
 * Register a class constructor so instances of it can round-trip through the
 * workflow event log (step arguments, step return values, workflow
 * arguments/return value).
 *
 * WDK's compiler normally wires this up automatically when it detects the
 * `WORKFLOW_SERIALIZE` / `WORKFLOW_DESERIALIZE` symbols on a class. Since unwdk
 * doesn't have a compiler, users register each class explicitly.
 *
 *     import { defineClass, WORKFLOW_SERIALIZE, WORKFLOW_DESERIALIZE } from "unwdk";
 *
 *     class Money {
 *       constructor(public cents: number, public currency: string) {}
 *       static [WORKFLOW_SERIALIZE](m: Money) {
 *         return { cents: m.cents, currency: m.currency };
 *       }
 *       static [WORKFLOW_DESERIALIZE](d: { cents: number; currency: string }) {
 *         return new Money(d.cents, d.currency);
 *       }
 *     }
 *
 *     defineClass("Money", Money);
 *
 * Classes must be registered at module load — before any workflow run touches
 * them — so both the workflow VM and the step runtime have them available.
 */
export function defineClass(classId: string, cls: SerializableClass): void {
  if (!classId || typeof classId !== "string") {
    throw new TypeError("unwdk.defineClass: classId must be a non-empty string");
  }
  if (typeof cls !== "function") {
    throw new TypeError("unwdk.defineClass: cls must be a class constructor");
  }
  if (typeof cls[WORKFLOW_SERIALIZE] !== "function") {
    throw new TypeError(
      `unwdk.defineClass("${classId}"): class must have a static [WORKFLOW_SERIALIZE] method`,
    );
  }
  if (typeof cls[WORKFLOW_DESERIALIZE] !== "function") {
    throw new TypeError(
      `unwdk.defineClass("${classId}"): class must have a static [WORKFLOW_DESERIALIZE] method`,
    );
  }
  const fullId = `class//unwdk/module//${classId}`;
  registerSerializationClass(fullId, cls as unknown as () => void);
  // Cache the class source for injection into the workflow VM bundle too —
  // the VM needs its own copy of the class registered in its own globalThis.
  classes.set(classId, {
    classId: fullId,
    source: (cls as unknown as { toString(): string }).toString(),
  });
}

export { WORKFLOW_DESERIALIZE, WORKFLOW_SERIALIZE };
