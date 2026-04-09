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
});
