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

  it("escapes control characters in CLI error values", () => {
    const result = captureCli(() => runCli(["node", "ts-why-slow", "fixtures/trace/basic", "--format", "bad\u001b]0;test\u0007"]));
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("bad\\x1b]0;test\\x07");
    expect(result.stderr).not.toContain("\u001b");
    expect(result.stderr).not.toContain("\u0007");
  });

  it("does not emit trace-supplied terminal control sequences in the normal CLI report", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-why-slow-terminal-"));
    try {
      const typeName = "Fixture\u001b]0;example\u0007";
      const event = { cat: "checkTypes", name: "instantiateType", dur: 8000, args: { typeName } };
      fs.writeFileSync(path.join(dir, "trace.json"), JSON.stringify([event]));
      const result = captureCli(() => runCli(["node", "ts-why-slow", dir, "--no-color"]));
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("Fixture\\x1b]0;example\\x07");
      expect(result.stdout).not.toContain("\u001b");
      const json = captureCli(() => runCli(["node", "ts-why-slow", dir, "--format", "json"]));
      expect(JSON.parse(json.stdout).top[0].typeName).toBe(typeName);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reports anonymous expression costs by location instead of assigning all costs to one file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-why-slow-anonymous-"));
    try {
      fs.writeFileSync(path.join(dir, "trace.json"), JSON.stringify([
        { cat: "check", name: "checkExpression", dur: 6000, args: { path: "a.ts", line: 2 } },
        { cat: "check", name: "checkExpression", dur: 5000, args: { path: "b.ts", line: 2 } },
        { cat: "check", name: "checkExpression", dur: 4000, args: { path: "a.ts", line: 2 } },
        { cat: "checkTypes", name: "structuredTypeRelatedTo", dur: 3000, args: { sourceId: 1, targetId: 2 } },
      ]));
      const result = captureCli(() => runCli(["node", "ts-why-slow", dir, "--format", "json"]));
      expect(result.exitCode).toBe(0);
      const report: AnalysisResult = JSON.parse(result.stdout);
      expect(report.top.map(({ location, durationMs, occurrences }) => [location?.file, durationMs, occurrences]))
        .toEqual([["a.ts", 10, 2], ["b.ts", 5, 1], [undefined, 3, 1]]);
      expect(report.totalDurationMs).toBe(18);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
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

  it.each(["trace.json", "shard.json", "types.json", "types.17-1.json", "legend.json", "hard-link", "symlink"])(
    "keeps trace inputs intact when the output targets %s",
    (target) => {
      if (target === "symlink" && process.platform === "win32") return;
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-why-slow-output-"));
      try {
        const event = { cat: "checkTypes", name: "instantiateType", dur: 8000, args: { typeName: "Fixture" } };
        const fixtures = new Map([
          ["trace.json", JSON.stringify([event])],
          ["shard.json", JSON.stringify({ traceEvents: [event] })],
          ["types.json", JSON.stringify([{ id: 1, display: "Fixture" }])],
          ["types.17-1.json", JSON.stringify([{ id: 1, display: "BuildFixture" }])],
          ["legend.json", "[]"],
        ]);
        for (const [name, content] of fixtures) fs.writeFileSync(path.join(dir, name), content);
        const outputPath = path.join(dir, target);
        if (target === "hard-link") fs.linkSync(path.join(dir, "trace.json"), outputPath);
        if (target === "symlink") fs.symlinkSync("trace.json", outputPath);

        const report = captureCli(() =>
          runCli(["node", "ts-why-slow", dir, "--format", "json", "--output", outputPath]),
        );
        expect(report.exitCode).toBe(1);
        expect(report.stderr).toContain("Refusing to overwrite trace input");
        expect(report.stdout).toBe("");
        for (const [name, content] of fixtures) {
          expect(fs.readFileSync(path.join(dir, name), "utf8")).toBe(content);
        }
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it.each(["absolute", "relative", "hard-link", "symlink", "out-of-range"])(
    "keeps source files read for line inference intact when output targets %s",
    (target) => {
      if (target === "symlink" && process.platform === "win32") return;
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-why-slow-source-output-"));
      try {
        const traceDir = path.join(dir, "trace");
        fs.mkdirSync(traceDir);
        const source = path.join(dir, "sample.ts");
        const content = "type A = string;\r\ntype B = A;";
        fs.writeFileSync(source, content);
        const event = { cat: "check", name: "checkExpression", dur: 8000, args: {
          typeName: "Fixture",
          path: target === "relative" ? "sample.ts" : source,
          pos: target === "out-of-range" ? content.length + 1 : content.indexOf("type B"),
        } };
        fs.writeFileSync(path.join(traceDir, "trace.json"), JSON.stringify([event]));
        const outputPath = target === "hard-link" || target === "symlink"
          ? path.join(dir, "report.json") : source;
        if (target === "hard-link") fs.linkSync(source, outputPath);
        if (target === "symlink") fs.symlinkSync(source, outputPath);

        const report = captureCli(() =>
          runCli(["node", "ts-why-slow", traceDir, "--format", "json", "--output", outputPath]),
        );
        expect(report.exitCode).toBe(1);
        expect(report.stderr).toContain("Refusing to overwrite trace input");
        expect(report.stdout).toBe("");
        expect(fs.readFileSync(source, "utf8")).toBe(content);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it.each([
    ["explicit line", { line: 2 }, "absolute"],
    ["no offset", {}, "relative"],
    ["negative offset", { pos: -1 }, "absolute"],
    ["fractional offset", { pos: 1.5 }, "absolute"],
    ["explicit line via hard link", { line: 2 }, "hard-link"],
    ["explicit line via symlink", { line: 2 }, "symlink"],
  ] as const)("keeps referenced source intact without line inference (%s)", (_label, location, target) => {
    if (target === "symlink" && process.platform === "win32") return;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-why-slow-source-ref-"));
    try {
      const traceDir = path.join(dir, "trace");
      fs.mkdirSync(traceDir);
      const source = path.join(dir, "sample.ts");
      const content = "type A = string;\ntype B = A;";
      fs.writeFileSync(source, content);
      const event = {
        cat: "check", name: "checkExpression", dur: 8000,
        args: { typeName: "Fixture", path: target === "relative" ? "sample.ts" : source, ...location },
      };
      fs.writeFileSync(path.join(traceDir, "trace.json"), JSON.stringify([event]));
      const outputPath = target === "hard-link" || target === "symlink" ? path.join(dir, "report.txt") : source;
      if (target === "hard-link") fs.linkSync(source, outputPath);
      if (target === "symlink") fs.symlinkSync(source, outputPath);
      const report = captureCli(() =>
        runCli(["node", "ts-why-slow", traceDir, "--format", "json", "--output", outputPath]),
      );
      expect(report.exitCode).toBe(1);
      expect(report.stderr).toContain("Refusing to overwrite trace input");
      expect(report.stdout).toBe("");
      expect(fs.readFileSync(source, "utf8")).toBe(content);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ["parse", "createSourceFile", undefined, "absolute"],
    ["program", "findSourceFile", undefined, "relative"],
    ["bind", "bindSourceFile", undefined, "absolute"],
    ["check", "checkSourceFile", 8000, "absolute"],
    ["check", "checkExpression", undefined, "absolute"],
    ["check", "checkExpression", 0, "absolute"],
    ["parse", "createSourceFile", undefined, "hard-link"],
    ["parse", "createSourceFile", undefined, "symlink"],
  ] as const)("protects referenced source even when %s:%s is not analyzed (%s, %s)",
    (cat, name, dur, target) => {
      if (target === "symlink" && process.platform === "win32") return;
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-why-slow-cold-source-"));
      try {
        const traceDir = path.join(dir, "trace");
        fs.mkdirSync(traceDir);
        const source = path.join(dir, "sample.ts");
        const content = "export type C = string;\n";
        fs.writeFileSync(source, content);
        const events = [
          { cat, name, dur, args: { path: target === "relative" ? "sample.ts" : source } },
          { cat: "checkTypes", name: "instantiateType", dur: 7000, args: { typeName: "HotType" } },
        ];
        fs.writeFileSync(path.join(traceDir, "trace.json"), JSON.stringify(events));
        const outputPath = target === "hard-link" || target === "symlink" ? path.join(dir, "alias.txt") : source;
        if (target === "hard-link") fs.linkSync(source, outputPath);
        if (target === "symlink") fs.symlinkSync(source, outputPath);
        // Ignored/untimed events must not change the reported timings.
        const ordinary = captureCli(() => runCli(["node", "ts-why-slow", traceDir, "--format", "json"]));
        expect(ordinary.exitCode).toBe(0);
        expect(JSON.parse(ordinary.stdout).top.map((entry: { typeName: string }) => entry.typeName)).toEqual(["HotType"]);
        const result = captureCli(() => runCli(["node", "ts-why-slow", traceDir, "--format", "json", "-o", outputPath]));
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("Refusing to overwrite trace input");
        expect(result.stdout).toBe("");
        expect(fs.readFileSync(source, "utf8")).toBe(content);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("protects every nested file reference without changing the chosen timing location", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-why-slow-many-source-"));
    try {
      const first = path.join(dir, "first.ts");
      const second = path.join(dir, "second.ts");
      const third = path.join(dir, "third.ts");
      for (const file of [first, second, third]) fs.writeFileSync(file, "type T = string;\n");
      fs.writeFileSync(path.join(dir, "trace.json"), JSON.stringify([
        { cat: "check", name: "checkExpression", dur: 7000, args: {
          file: first, line: 1, typeName: "HotType",
          nested: [{ path: second }, { path: third }],
        } },
      ]));
      const ordinary = captureCli(() => runCli(["node", "ts-why-slow", dir, "--format", "json"]));
      expect(ordinary.exitCode).toBe(0);
      expect(JSON.parse(ordinary.stdout).top[0].location.file).toBe(first.replace(/\\/g, "/"));
      for (const file of [first, second, third]) {
        const result = captureCli(() => runCli(["node", "ts-why-slow", dir, "--format", "json", "-o", file]));
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("Refusing to overwrite trace input");
        expect(fs.readFileSync(file, "utf8")).toBe("type T = string;\n");
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("allows writing reports when source files are missing and when unrelated reports already exist", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-why-slow-missing-source-"));
    try {
      const missingSource = path.join(dir, "not-present.ts");
      const event = { cat: "check", name: "checkExpression", dur: 8000,
        args: { typeName: "Fixture", path: missingSource, pos: 0 } };
      fs.writeFileSync(path.join(dir, "trace.json"), JSON.stringify([event]));
      const outputPath = path.join(dir, "report.txt");
      fs.writeFileSync(outputPath, "old report");
      const report = captureCli(() =>
        runCli(["node", "ts-why-slow", dir, "--format", "json", "--output", outputPath]),
      );
      expect(report.exitCode).toBe(0);
      expect(JSON.parse(fs.readFileSync(outputPath, "utf8")).top[0].typeName).toBe("Fixture");
      expect(fs.existsSync(missingSource)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([["{", "Failed to parse"], ["{}", "Invalid trace structure in"]])("does not replace a report for a malformed compiler trace shard (%s)", (contents, message) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-why-slow-partial-"));
    try {
      const event = { cat: "checkTypes", name: "instantiateType", dur: 8000, args: { typeName: "Fixture" } };
      fs.writeFileSync(path.join(dir, "trace.17-1.json"), JSON.stringify([event]));
      fs.writeFileSync(path.join(dir, "trace.17-2.json"), contents);
      const outputPath = path.join(dir, "report.json");
      fs.writeFileSync(outputPath, JSON.stringify({ previous: true }));
      const result = captureCli(() =>
        runCli(["node", "ts-why-slow", dir, "--format", "json", "--output", outputPath]),
      );
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(`${message} ${path.join(dir, "trace.17-2.json")}`);
      expect(result.stdout).toBe("");
      expect(fs.readFileSync(outputPath, "utf8")).toBe(JSON.stringify({ previous: true }));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not overwrite a report when one event in an otherwise valid compiler shard is malformed", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-why-slow-mixed-shard-"));
    try {
      const valid = { name: "instantiateType", cat: "checkTypes", dur: 2000, args: { typeName: "Actual" } };
      fs.writeFileSync(path.join(dir, "trace.json"), JSON.stringify([valid]));
      fs.writeFileSync(path.join(dir, "trace.2.json"), JSON.stringify([valid, { cat: "checkTypes", dur: 999999 }]));
      const output = path.join(dir, "report.md");
      fs.writeFileSync(output, "existing report");
      const result = captureCli(() => runCli(["node", "ts-why-slow", dir, "--format", "md", "--output", output]));
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toMatch(/Invalid trace structure.*trace\.2\.json.*event 2/);
      expect(fs.readFileSync(output, "utf8")).toBe("existing report");
      expect(result.stdout).toBe("");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not overwrite an existing report when the matching type map is corrupt", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-why-slow-type-map-"));
    try {
      const event = { cat: "checkTypes", name: "instantiateType", dur: 8000, args: { typeId: 42 } };
      fs.writeFileSync(path.join(dir, "trace.17-1.json"), JSON.stringify([event]));
      fs.writeFileSync(path.join(dir, "types.17-1.json"), "{");
      const outputPath = path.join(dir, "report.json");
      fs.writeFileSync(outputPath, "previous report");
      const result = captureCli(() =>
        runCli(["node", "ts-why-slow", dir, "--format", "json", "--output", outputPath]),
      );
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(path.join(dir, "types.17-1.json"));
      expect(result.stdout).toBe("");
      expect(fs.readFileSync(outputPath, "utf8")).toBe("previous report");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("preserves an existing report if type map IDs conflict", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-why-slow-duplicate-map-"));
    try {
      fs.writeFileSync(path.join(dir, "trace.json"), JSON.stringify([
        { cat: "checkTypes", name: "instantiateType", dur: 8000, args: { typeId: 42 } },
      ]));
      fs.writeFileSync(path.join(dir, "types.json"), JSON.stringify([
        { id: 42, display: "Correct" }, { id: 42, display: "Wrong" },
      ]));
      const outputPath = path.join(dir, "report.json");
      fs.writeFileSync(outputPath, "previous report");
      const result = captureCli(() =>
        runCli(["node", "ts-why-slow", dir, "--format", "json", "--output", outputPath]),
      );
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("duplicate type ID 42");
      expect(result.stderr).toContain(path.join(dir, "types.json"));
      expect(fs.readFileSync(outputPath, "utf8")).toBe("previous report");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(["trace.2.json", "trace.7-2.json", "types.json", "types.2.json", "types.7-2.json", "legend.json", "TRACE.3.JSON"])(
    "refuses creating reserved compiler artifact %s inside a trace directory",
    (name) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-why-slow-reserved-"));
      try {
        const trace = JSON.stringify([{ cat: "checkTypes", name: "instantiateType", dur: 5000, args: { typeName: "Fixture" } }]);
        fs.writeFileSync(path.join(dir, "trace.json"), trace);
        const output = path.join(dir, name);
        const rejected = captureCli(() => runCli(["node", "ts-why-slow", dir, "--format", "json", "--output", output]));
        expect(rejected.exitCode).toBe(1);
        expect(rejected.stderr).toContain("reserved compiler artifact");
        expect(fs.existsSync(output)).toBe(false);
        expect(fs.readFileSync(path.join(dir, "trace.json"), "utf8")).toBe(trace);
        const repeated = captureCli(() => runCli(["node", "ts-why-slow", dir, "--format", "json"]));
        expect(repeated.exitCode).toBe(0);
        expect(JSON.parse(repeated.stdout).top[0].typeName).toBe("Fixture");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("allows a reserved-looking report name outside the analyzed trace directory", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-why-slow-reserved-outside-"));
    try {
      const traceDir = path.join(dir, "input");
      fs.mkdirSync(traceDir);
      fs.writeFileSync(path.join(traceDir, "trace.json"), JSON.stringify([
        { cat: "checkTypes", name: "instantiateType", dur: 5000, args: { typeName: "Fixture" } },
      ]));
      const output = path.join(dir, "trace.2.json");
      const result = captureCli(() => runCli(["node", "ts-why-slow", traceDir, "--format", "json", "--output", output]));
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(fs.readFileSync(output, "utf8")).top[0].typeName).toBe("Fixture");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects a reserved output through a directory alias", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-why-slow-reserved-alias-"));
    try {
      const traceDir = path.join(dir, "input");
      fs.mkdirSync(traceDir);
      fs.writeFileSync(path.join(traceDir, "trace.json"), JSON.stringify([
        { cat: "checkTypes", name: "instantiateType", dur: 5000, args: { typeName: "Fixture" } },
      ]));
      const alias = path.join(dir, "alias");
      fs.symlinkSync(traceDir, alias, process.platform === "win32" ? "junction" : "dir");
      const output = path.join(alias, "trace.2.json");
      const result = captureCli(() => runCli(["node", "ts-why-slow", traceDir, "--format", "json", "--output", output]));
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("reserved compiler artifact");
      expect(fs.existsSync(path.join(traceDir, "trace.2.json"))).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")("does not follow a dangling output link to create a reserved artifact", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-why-slow-dangling-output-"));
    try {
      fs.writeFileSync(path.join(dir, "trace.json"), JSON.stringify([
        { cat: "checkTypes", name: "instantiateType", dur: 5000, args: { typeName: "Fixture" } },
      ]));
      const target = path.join(dir, "trace.2.json");
      const output = path.join(dir, "report.json");
      fs.symlinkSync(target, output);
      const result = captureCli(() => runCli(["node", "ts-why-slow", dir, "--format", "json", "--output", output]));
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("dangling output symlink");
      expect(fs.existsSync(target)).toBe(false);
      expect(fs.lstatSync(output).isSymbolicLink()).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("allows replacing a previously generated JSON report in the trace directory", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-why-slow-repeat-report-"));
    try {
      const trace = JSON.stringify([{
        cat: "checkTypes", name: "instantiateType", dur: 8000, args: { typeName: "Fixture" },
      }]);
      fs.writeFileSync(path.join(dir, "trace.json"), trace);
      const outputPath = path.join(dir, "report.json");
      const args = ["node", "ts-why-slow", dir, "--format", "json", "--output", outputPath];
      expect(captureCli(() => runCli(args)).exitCode).toBe(0);
      expect(captureCli(() => runCli([...args, "--min-ms", "9"])).exitCode).toBe(0);
      const report: AnalysisResult = JSON.parse(fs.readFileSync(outputPath, "utf8"));
      expect(report.top).toEqual([]);
      expect(fs.readFileSync(path.join(dir, "trace.json"), "utf8")).toBe(trace);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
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
