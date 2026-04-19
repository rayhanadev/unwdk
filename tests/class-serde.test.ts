import { afterEach, describe, expect, test } from "vitest";
import {
  __clearClasses,
  defineClass,
  listRegisteredClasses,
  type SerializableClass,
  WORKFLOW_DESERIALIZE,
  WORKFLOW_SERIALIZE,
} from "../src/class-serde.js";

afterEach(() => {
  __clearClasses();
});

/** Build a minimal serde-compliant class without tripping Vite's SSR transform. */
function buildValidClass(): SerializableClass {
  // biome-ignore lint/suspicious/noExplicitAny: runtime class
  return new Function(
    "SER",
    "DES",
    `return class X {
      constructor(v) { this.v = v; }
      static [SER](x) { return { v: x.v }; }
      static [DES](d) { return new X(d.v); }
    };`,
  )(WORKFLOW_SERIALIZE, WORKFLOW_DESERIALIZE) as SerializableClass;
}

describe("defineClass", () => {
  test("valid class registers and appears in listRegisteredClasses", () => {
    const X = buildValidClass();
    defineClass("X", X);
    const list = listRegisteredClasses();
    expect(list).toHaveLength(1);
    expect(list[0]?.classId).toBe("class//unwdk/module//X");
    expect(list[0]?.source).toContain("class X");
  });

  test("empty classId throws", () => {
    expect(() => defineClass("", buildValidClass())).toThrow(/non-empty string/);
  });

  test("non-string classId throws", () => {
    // biome-ignore lint/suspicious/noExplicitAny: intentionally wrong
    expect(() => defineClass(123 as any, buildValidClass())).toThrow(/non-empty string/);
  });

  test("non-function cls throws", () => {
    // biome-ignore lint/suspicious/noExplicitAny: intentionally wrong
    expect(() => defineClass("X", {} as any)).toThrow(/class constructor/);
  });

  test("missing [WORKFLOW_SERIALIZE] static throws", () => {
    // biome-ignore lint/suspicious/noExplicitAny: intentionally incomplete
    const NoSerialize: any = new Function(
      "DES",
      `return class Y {
        static [DES](d) { return new Y(); }
      };`,
    )(WORKFLOW_DESERIALIZE);
    expect(() => defineClass("Y", NoSerialize)).toThrow(/WORKFLOW_SERIALIZE/);
  });

  test("missing [WORKFLOW_DESERIALIZE] static throws", () => {
    // biome-ignore lint/suspicious/noExplicitAny: intentionally incomplete
    const NoDeserialize: any = new Function(
      "SER",
      `return class Z {
        static [SER](z) { return {}; }
      };`,
    )(WORKFLOW_SERIALIZE);
    expect(() => defineClass("Z", NoDeserialize)).toThrow(/WORKFLOW_DESERIALIZE/);
  });
});

describe("class-serde re-exports", () => {
  test("symbols use the same Symbol.for keys WDK uses", () => {
    expect(WORKFLOW_SERIALIZE).toBe(Symbol.for("workflow-serialize"));
    expect(WORKFLOW_DESERIALIZE).toBe(Symbol.for("workflow-deserialize"));
  });
});

describe("listRegisteredClasses + __clearClasses", () => {
  test("empty after clear", () => {
    defineClass("A", buildValidClass());
    expect(listRegisteredClasses()).toHaveLength(1);
    __clearClasses();
    expect(listRegisteredClasses()).toHaveLength(0);
  });

  test("accumulates in registration order", () => {
    defineClass("First", buildValidClass());
    defineClass("Second", buildValidClass());
    const ids = listRegisteredClasses().map((c) => c.classId);
    expect(ids).toEqual(["class//unwdk/module//First", "class//unwdk/module//Second"]);
  });
});
