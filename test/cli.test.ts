import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli.js";
import type { AnalysisResult } from "../src/types.js";

describe("runCli", () => {
  it("rejects invalid format values", () => {
    const result = captureCli(() => runCli(["node", "ts-why-slow", "fixtures/trace/basic", "--format", "bogus"]));

    expect(result.exitCode).toBe(1);
    expect(result.stderr.trim()).toBe("--format must be one of: table, json, md. Received: bogus");
    expect(result.stdout).toBe("");
  });

  it.each(["0", "1.5", "10abc", "1e2", "9007199254740992"])("rejects invalid top value %s", (value) => {
    const result = captureCli(() => runCli(["node", "ts-why-slow", "fixtures/trace/basic", "--top", value]));

    expect(result.exitCode).toBe(1);
    expect(result.stderr.trim()).toBe(`--top must be a positive integer. Received: ${value}`);
  });

  it("rejects negative min-ms values", () => {
    const result = captureCli(() => runCli(["node", "ts-why-slow", "fixtures/trace/basic", "--min-ms", "-1"]));

    expect(result.exitCode).toBe(1);
    expect(result.stderr.trim()).toBe("--min-ms must be a non-negative number. Received: -1");
  });

  it("applies min-ms to each type's total, not individual events", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-why-slow-min-ms-"));
    try {
      const events = [
        ["FrequentType", 2000],
        ["FrequentType", 3000],
        ["RareType", 4000],
        ["SlowestType", 6000],
      ].map(([typeName, dur]) => ({
        cat: "checkTypes", name: "instantiateType", dur, args: { typeName },
      }));
      fs.writeFileSync(path.join(dir, "trace.json"), JSON.stringify(events));

      const result = captureCli(() =>
        runCli(["node", "ts-why-slow", dir, "--min-ms", "5", "--format", "json"]),
      );
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe("");
      const report: AnalysisResult = JSON.parse(result.stdout);
      expect(report.top.map(({ typeName, durationMs, occurrences }) => [
        typeName, durationMs, occurrences,
      ])).toEqual([
        ["SlowestType", 6, 1],
        ["FrequentType", 5, 2],
      ]);
      expect(report.totalDurationMs).toBe(11);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("prints runtime failures without a stack trace", () => {
    const missingTraceDir = path.join(os.tmpdir(), "ts-why-slow-missing-trace-dir");
    const result = captureCli(() => runCli(["node", "ts-why-slow", missingTraceDir]));

    expect(result.exitCode).toBe(1);
    expect(result.stderr.trim()).toBe(`Trace directory not found: ${missingTraceDir}`);
    expect(result.stderr).not.toMatch(/\n\s*at /);
    expect(result.stderr).not.toContain("Node.js");
  });

  it("writes file output without ansi escape codes", () => {
    const outputPath = path.join(os.tmpdir(), `ts-why-slow-${process.pid}-${Date.now()}.txt`);

    try {
      const result = captureCli(() =>
        runCli(["node", "ts-why-slow", "fixtures/trace/basic", "--output", outputPath]),
      );

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout.trim()).toBe(`Report written to ${outputPath}`);

      const report = fs.readFileSync(outputPath, "utf8");
      expect(report).toContain("UserWithPermissions");
      expect(report).not.toMatch(/\u001b\[/);
    } finally {
      fs.rmSync(outputPath, { force: true });
    }
  });
});

function captureCli(run: () => number): { exitCode: number; stdout: string; stderr: string } {
  let stdout = "";
  let stderr = "";

  const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array) => {
    stdout += toText(chunk);
    return true;
  }) as never);
  const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(((chunk: string | Uint8Array) => {
    stderr += toText(chunk);
    return true;
  }) as never);

  try {
    const exitCode = run();
    return { exitCode, stdout, stderr };
  } finally {
    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
  }
}

function toText(chunk: string | Uint8Array): string {
  return typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
}
