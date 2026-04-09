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
});
