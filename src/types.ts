import type { StandardSchemaV1 } from "@standard-schema/spec";
import type {
  Hook,
  HookOptions,
  RequestWithResponse,
  Webhook,
  WebhookOptions,
} from "@workflow/core";
import type { StringValue } from "ms";

/**
 * An event type with an optional payload schema. Produced by `eventType(...)`.
 */
export interface EventType<
  Name extends string = string,
  Schema extends StandardSchemaV1 | undefined = StandardSchemaV1 | undefined,
> {
  readonly name: Name;
  readonly schema: Schema;
  /** Phantom type carrier — narrowed at use sites. */
  readonly __dataType?: Schema extends StandardSchemaV1
    ? StandardSchemaV1.InferInput<Schema>
    : unknown;
}

// biome-ignore lint/suspicious/noExplicitAny: union helper
export type AnyEventType = EventType<string, any>;

export type InferEventData<E extends AnyEventType, Name extends string = E["name"]> =
  Extract<E, { name: Name }> extends EventType<Name, infer S>
    ? S extends StandardSchemaV1
      ? StandardSchemaV1.InferInput<S>
      : unknown
    : never;

export interface EventPayload<E extends AnyEventType = AnyEventType> {
  name: E["name"];
  data: InferEventData<E>;
  /** Optional idempotency key. */
  id?: string;
  /** Optional timestamp (ms). */
  ts?: number;
}

export type Trigger<E extends AnyEventType = AnyEventType> = { event: E } | { cron: string };

export type InferTriggerEvent<T extends Trigger> = T extends { event: infer E extends AnyEventType }
  ? E
  : never;

export interface HandlerContext<E extends AnyEventType | undefined = AnyEventType> {
  event: E extends AnyEventType
    ? { name: E["name"]; data: InferEventData<E>; id: string; ts: number }
    : { name: string; data: unknown; id: string; ts: number };
  step: StepTools;
  runId: string;
  attempt: number;
}

/**
 * Module-level step handle returned by `unwdk.step(...)`. This is the only
 * shape `step.run` accepts — inline callbacks aren't supported in v1 because
 * they can't cross the WDK VM boundary.
 */
export interface StepHandle<
  Args extends readonly unknown[] = readonly unknown[],
  Result = unknown,
> {
  readonly __unwdkStepId: string;
  readonly __args?: Args;
  readonly __result?: Result;
}

export interface StepTools {
  /** Handle form — gets full arg/result type inference. */
  run<H extends StepHandle>(
    handle: H,
    ...args: NonNullable<H["__args"]> extends readonly unknown[] ? NonNullable<H["__args"]> : []
  ): Promise<NonNullable<H["__result"]>>;

  /** String-id form — untyped args/result; resolution happens at runtime. */
  run<R = unknown>(id: string, ...args: unknown[]): Promise<R>;

  sleep(id: string, duration: StringValue | Date | number): Promise<void>;
  sleepUntil(id: string, date: Date): Promise<void>;

  /**
   * Create a hook that an external system can resume via `resumeHook(token,
   * payload)`. Returns the `Hook<T>` directly — `await hook` for the next
   * payload, iterate with `for await` for multiple payloads, read `hook.token`
   * to echo it to the external system, or call `hook.dispose()` to release.
   *
   * The `id` arg is unwdk-local for dev logging; WDK assigns its own
   * correlation id internally.
   */
  waitForEvent<T = unknown>(id: string, opts?: HookOptions): Hook<T>;

  /**
   * Create a public webhook URL. WDK auto-registers a random token; hit
   * `hook.url` from any external system (a 3rd-party callback, a button in an
   * email, whatever) to feed a `Request` into the run.
   */
  waitForWebhook(id: string, opts?: WebhookOptions): Webhook<Request>;
  waitForWebhook(
    id: string,
    opts: WebhookOptions & { respondWith: "manual" },
  ): Webhook<RequestWithResponse>;
}

export interface CreateFunctionOptions<T extends Trigger = Trigger> {
  id: string;
  name?: string;
  trigger: T;
}

export interface StepOptions {
  /**
   * Maximum number of automatic retries for a transient failure in this step.
   * Thrown `FatalError` terminates immediately regardless. Defaults to the
   * WDK platform default (currently 3 delivery attempts).
   */
  maxRetries?: number;
}

export interface UnwdkFunction<
  T extends Trigger = Trigger,
  // biome-ignore lint/suspicious/noExplicitAny: phantom
  R = any,
> {
  readonly id: string;
  readonly name: string;
  readonly trigger: T;
  readonly workflowId: string;
  /** @internal */
  readonly __unwdk: {
    handler: (ctx: HandlerContext<InferTriggerEvent<T>>) => Promise<R>;
    opts: CreateFunctionOptions<T>;
    /** Rewritten handler source string — evaluated inside the WDK VM. */
    handlerSrc: string;
  };
}
