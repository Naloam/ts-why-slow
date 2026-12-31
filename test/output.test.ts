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
    expect(output).not.toMatch(/\u001b\[/);
  });

  it("renders trace-controlled terminal characters as visible text, even with color enabled", () => {
    const name = "Label\u001b]0;fixture\u0007";
    const file = "bad\u009b2J\r\nfile.ts";
    const result = {
      top: [{ typeName: name, durationMs: 10, location: { file, line: 1 }, occurrences: 1, rawKinds: [] }],
      suggestions: [{ typeName: name, reason: "fixture", advice: "line\u0008\ttext\u007f" }],
      totalDurationMs: 10,
    };
    for (const color of [false, true]) {
      const table = renderOutput(result, "table", color);
      expect(table).toContain("\\x1b]0;fixture\\x07");
      expect(table).toContain("bad\\x9b2J\\x0d\\x0afile.ts");
      expect(table).toContain("line\\x08\\x09text\\x7f");
      expect(table).not.toContain("\u001b]0;");
      expect(table).not.toContain("\u009b");
      expect(table).not.toContain("\u0007");
      expect(table).not.toContain("\r");
    }
  });

  it("keeps Markdown free of control bytes and JSON semantically unchanged", () => {
    const typeName = "T\u001b]0;fixture\u0007\u009b\u007f";
    const result = {
      top: [{ typeName, durationMs: 10, location: { file: "a.ts", line: 1 }, occurrences: 1, rawKinds: [] }],
      suggestions: [], totalDurationMs: 10,
    };
    const md = renderOutput(result, "md", false);
    expect(md).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
    const json = renderOutput(result, "json", false);
    expect(json).not.toMatch(/[\u007f-\u009f]/);
    expect(JSON.parse(json)).toEqual(result);
  });

  it("renders markdown report", () => {
    const output = renderOutput(
      {
        top: [
          {
            typeName: "DeepPartial<AppConfig>",
            durationMs: 120,
            location: { file: "src/config.ts", line: 8 },
            occurrences: 2,
            rawKinds: ["checkTypes:structuredTypeRelatedTo"],
          },
        ],
        suggestions: [
          {
            typeName: "DeepPartial<AppConfig>",
            reason: "deep type",
            advice: "Use bounded depth",
          },
        ],
        totalDurationMs: 240,
      },
      "md",
      false,
    );

    expect(output).toContain("# ts-why-slow report");
    expect(output).toContain("| # | Type | Location | Duration | Share | Hits |");
    expect(output).toContain("## Suggestions");
    expect(output).toContain("DeepPartial&lt;AppConfig&gt;");

  });
  it("keeps trace text literal inside Markdown table cells and suggestions", () => {
    const typeName = "Box<A & B | C> *x* _y_ `z` [link] ~x~";
    const file = "C:\\src\\a|b.ts";
    const advice = "keep <T> &amp; \r\n [x](y)";
    const result = {
      top: [{ typeName, durationMs: 10, location: { file, line: 3 }, occurrences: 1, rawKinds: [] }],
      suggestions: [{ typeName, reason: "fixture", advice }],
      totalDurationMs: 10,
    };
    const md = renderOutput(result, "md", false);
    const escapedName = "Box&lt;A &amp; B &#124; C&gt; &#42;x&#42; &#95;y&#95; &#96;z&#96; &#91;link&#93; &#126;x&#126;";
    expect(md).toContain(`| 1 | ${escapedName} | C:&#92;src&#92;a&#124;b.ts:3 | 10ms | 100.0% | 1 |`);
    expect(md).toContain(`- **${escapedName}**: keep &lt;T&gt; &amp;amp;   &#91;x&#93;(y)`);
    expect(JSON.parse(renderOutput(result, "json", false))).toEqual(result);
  });
});
