export { Unwdk, type UnwdkOptions } from "./client.js";
export { eventType } from "./events/event-type.js";
export { serve, type ServeOptions } from "./serve.js";
export {
  defineClass,
  type SerializableClass,
  WORKFLOW_DESERIALIZE,
  WORKFLOW_SERIALIZE,
} from "./class-serde.js";

// Errors
export { FatalError, RetryableError, type RetryableErrorOptions } from "@workflow/errors";

// Run handle
export { Run } from "@workflow/core/runtime";

// Types from @workflow/core for authoring
export {
  defineHook,
  getStepMetadata,
  getWorkflowMetadata,
  getWritable,
  type Hook,
  type HookOptions,
  type RequestWithResponse,
  type StepMetadata,
  type TypedHook,
  type Webhook,
  type WebhookOptions,
  type WorkflowMetadata,
  type WorkflowWritableStreamOptions,
} from "@workflow/core";

// Server-side hook/webhook resumption — call from an API route to feed a
// payload into a suspended run.
export { getHookByToken, resumeHook, resumeWebhook } from "@workflow/core/runtime";

// unwdk's own types
export type {
  AnyEventType,
  CreateFunctionOptions,
  EventPayload,
  EventType,
  HandlerContext,
  InferEventData,
  InferTriggerEvent,
  StepHandle,
  StepOptions,
  StepTools,
  Trigger,
  UnwdkFunction,
} from "./types.js";
