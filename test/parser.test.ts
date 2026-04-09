import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseTraceDirectory } from "../src/parser.js";

describe("parseTraceDirectory", () => {
  it("parses trace events into timing entries", () => {
    const traceDir = path.resolve("fixtures/trace/basic");
    const entries = parseTraceDirectory(traceDir);

    expect(entries.length).toBe(3);
    expect(entries[0]?.typeName).toBe("UserWithPermissions");
    expect(entries[0]?.durationMs).toBe(4823);
  });

  it("resolves type names from types.json by type id", () => {
    const traceDir = path.resolve("fixtures/trace/id-map");
    const entries = parseTraceDirectory(traceDir);

    expect(entries[0]?.typeName).toBe("UserWithPermissions -> DeepPartial<AppConfig>");
    expect(entries[0]?.durationMs).toBe(5000);
  });

  it("infers line number from file path and position", () => {
    const traceDir = path.resolve("fixtures/trace/id-map");
    const entries = parseTraceDirectory(traceDir);
    const checkExpression = entries.find((entry) => entry.kind === "check:checkExpression");

    expect(checkExpression?.file).toContain("src/app.ts");
    expect(checkExpression?.line).toBe(2);
  });

  it("ignores malformed non-trace json files", () => {
    const traceDir = path.resolve("fixtures/trace/id-map");
    const entries = parseTraceDirectory(traceDir);

    expect(entries.length).toBeGreaterThan(0);
    expect(entries.some((entry) => entry.typeName.includes("UserWithPermissions"))).toBe(true);
  });
});
