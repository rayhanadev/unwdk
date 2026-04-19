import { describe, expect, test } from "vitest";
import * as unwdk from "../src/index.js";

describe("public barrel", () => {
  test("all documented value exports are functions / classes", () => {
    // Value exports
    expect(typeof unwdk.Unwdk).toBe("function");
    expect(typeof unwdk.eventType).toBe("function");
    expect(typeof unwdk.serve).toBe("function");
    expect(typeof unwdk.defineClass).toBe("function");
    expect(typeof unwdk.FatalError).toBe("function");
    expect(typeof unwdk.RetryableError).toBe("function");
    expect(typeof unwdk.Run).toBe("function");
    // From @workflow/core
    expect(typeof unwdk.defineHook).toBe("function");
    expect(typeof unwdk.getStepMetadata).toBe("function");
    expect(typeof unwdk.getWorkflowMetadata).toBe("function");
    expect(typeof unwdk.getWritable).toBe("function");
    expect(typeof unwdk.getHookByToken).toBe("function");
    expect(typeof unwdk.resumeHook).toBe("function");
    expect(typeof unwdk.resumeWebhook).toBe("function");
  });

  test("WORKFLOW_SERIALIZE / WORKFLOW_DESERIALIZE are re-exported symbols", () => {
    expect(typeof unwdk.WORKFLOW_SERIALIZE).toBe("symbol");
    expect(typeof unwdk.WORKFLOW_DESERIALIZE).toBe("symbol");
    expect(unwdk.WORKFLOW_SERIALIZE).toBe(Symbol.for("workflow-serialize"));
    expect(unwdk.WORKFLOW_DESERIALIZE).toBe(Symbol.for("workflow-deserialize"));
  });

  test("Unwdk instance exposes the expected methods", () => {
    const u = new unwdk.Unwdk({ id: "barrel" });
    for (const m of [
      "step",
      "createFunction",
      "send",
      "start",
      "fetchRun",
      "cancelRun",
      "wakeUpRun",
      "reenqueueRun",
      "recreateRun",
      "listStreams",
      "readStream",
    ] as const) {
      expect(typeof u[m]).toBe("function");
    }
  });
});
