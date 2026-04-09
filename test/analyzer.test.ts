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
});
