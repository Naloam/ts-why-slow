import { describe, expect, it } from "vitest";
import { analyzeSlowTypes } from "../src/analyzer.js";

describe("analyzeSlowTypes", () => {
  it("sorts and limits top slow types", () => {
    const result = analyzeSlowTypes(
      [
        { typeName: "A", durationMs: 300, file: "a.ts", line: 1, kind: "check:A" },
        { typeName: "B", durationMs: 900, file: "b.ts", line: 2, kind: "check:B" },
        { typeName: "C", durationMs: 500, file: "c.ts", line: 3, kind: "check:C" },
      ],
      { top: 2, minMs: 1 },
    );

    expect(result.top.map((x) => x.typeName)).toEqual(["B", "C"]);
    expect(result.top[0]?.durationMs).toBe(900);
  });

  it("generates advice for deep partial style types", () => {
    const result = analyzeSlowTypes(
      [
        {
          typeName: "DeepPartial<AppConfig>",
          durationMs: 1500,
          file: "config.ts",
          line: 10,
          kind: "check:Deep",
        },
      ],
      { top: 5, minMs: 1 },
    );

    expect(result.suggestions[0]?.advice).toContain("bounded");
  });

  it("deduplicates suggestions for repeated type names", () => {
    const result = analyzeSlowTypes(
      [
        { typeName: "SameType", durationMs: 120, file: "a.ts", line: 1, kind: "check:A" },
        { typeName: "SameType", durationMs: 140, file: "b.ts", line: 2, kind: "check:B" },
      ],
      { top: 10, minMs: 1 },
    );

    expect(result.suggestions.length).toBe(1);
  });

  it("aggregates the same type across different locations", () => {
    const result = analyzeSlowTypes(
      [
        { typeName: "SharedType<T>", durationMs: 300, file: "a.ts", line: 1, kind: "check:A" },
        { typeName: "SharedType<T>", durationMs: 250, file: "b.ts", line: 2, kind: "check:B" },
        { typeName: "OtherType", durationMs: 400, file: "c.ts", line: 3, kind: "check:C" },
      ],
      { top: 10, minMs: 1 },
    );

    expect(result.top.map((x) => [x.typeName, x.durationMs, x.occurrences])).toEqual([
      ["SharedType<T>", 550, 2],
      ["OtherType", 400, 1],
    ]);
    expect(result.top[0]?.location).toEqual({ file: "a.ts", line: 1, character: undefined });
  });
  it("keeps anonymous hotspots at different locations separate", () => {
    const result = analyzeSlowTypes([
      { typeName: "<anonymous type>", durationMs: 12, file: "a.ts", line: 1, kind: "check:expression" },
      { typeName: "<anonymous type>", durationMs: 8, file: "a.ts", line: 1, kind: "check:expression" },
      { typeName: "<anonymous type>", durationMs: 15, file: "b.ts", line: 1, kind: "check:expression" },
      { typeName: "<anonymous type>", durationMs: 9, file: "a.ts", line: 2, kind: "check:expression" },
      { typeName: "<anonymous type>", durationMs: 7, kind: "checkTypes:relation" },
      { typeName: "<anonymous type>", durationMs: 6, kind: "checkTypes:relation" },
      { typeName: "Named", durationMs: 25, file: "b.ts", line: 1, kind: "check:type" },
    ], { top: 10, minMs: 1 });
    expect(result.top.map(({ typeName, location, durationMs, occurrences }) => [
      typeName, location?.file, location?.line, durationMs, occurrences,
    ])).toEqual([
      ["Named", "b.ts", 1, 25, 1],
      ["<anonymous type>", "a.ts", 1, 20, 2],
      ["<anonymous type>", "b.ts", 1, 15, 1],
      ["<anonymous type>", undefined, undefined, 13, 2],
      ["<anonymous type>", "a.ts", 2, 9, 1],
    ]);
    expect(result.totalDurationMs).toBe(82);
  });

  it("separates missing line and character from known coordinates for empty types", () => {
    const base = { typeName: "{}", file: "a.ts", durationMs: 3, kind: "check:type" };
    const result = analyzeSlowTypes([
      base, { ...base, line: 1 }, { ...base, line: 1, character: 0 },
      { ...base, line: 1, character: 1 }, { ...base, line: 1, character: 1 },
    ], { top: 10, minMs: 4 });
    expect(result.top).toHaveLength(1);
    expect(result.top[0]).toMatchObject({ location: { file: "a.ts", line: 1, character: 1 }, durationMs: 6, occurrences: 2 });
    expect(result.totalDurationMs).toBe(6);
  });
});
