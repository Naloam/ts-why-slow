import { describe, expect, it } from "vitest";
import { renderOutput } from "../src/output.js";

describe("renderOutput", () => {
  it("renders json format", () => {
    const output = renderOutput(
      {
        top: [
          {
            typeName: "T",
            durationMs: 100,
            location: { file: "a.ts", line: 1 },
            occurrences: 1,
            rawKinds: ["k"],
          },
        ],
        suggestions: [],
        totalDurationMs: 100,
      },
      "json",
      false,
    );

    expect(output).toContain('"typeName": "T"');
  });

  it("renders table with share and hits", () => {
    const output = renderOutput(
      {
        top: [
          {
            typeName: "Fast<T>",
            durationMs: 50,
            location: { file: "a.ts", line: 2 },
            occurrences: 3,
            rawKinds: ["k"],
          },
        ],
        suggestions: [],
        totalDurationMs: 100,
      },
      "table",
      false,
    );

    expect(output).toContain("Share");
    expect(output).toContain("Hits");
    expect(output).toContain("50.0%");
  });
});
