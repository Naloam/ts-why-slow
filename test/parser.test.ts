import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import ts from "typescript";
import { parseTraceDirectory } from "../src/parser.js";

describe("parseTraceDirectory", () => {
  it.each(["array", "wrapped"])("reads large compiler traces (%s)", (format) => {
    const events = [
      { name: "instantiateType", cat: "checkTypes", dur: 1000, args: { typeName: "First" } },
      ...Array.from({ length: 150_000 }, () => ({ name: "parseSourceFile", cat: "parse", dur: 1 })),
      { name: "instantiateType", cat: "checkTypes", dur: 2000, args: { typeName: "Last" } },
    ];
    const json = JSON.stringify(format === "array" ? events : { traceEvents: events });

    withTempTraceDir({ "trace.json": json }, (traceDir) => {
      expect(parseTraceDirectory(traceDir).map((entry) => entry.typeName)).toEqual(["First", "Last"]);
    });
  });

  it("parses trace events into timing entries", () => {
    const traceDir = path.resolve("fixtures/trace/basic");
    const entries = parseTraceDirectory(traceDir);

    expect(entries.length).toBe(3);
    expect(entries[0]?.typeName).toBe("UserWithPermissions");
    expect(entries[0]?.durationMs).toBe(4823);
    expect(entries[0]?.file).toBe("types/user.ts");
  });

  it("resolves type names from types.json by type id", () => {
    const traceDir = path.resolve("fixtures/trace/id-map");
    const entries = parseTraceDirectory(traceDir);

    expect(entries[0]?.typeName).toBe("UserWithPermissions -> DeepPartial<AppConfig>");
    expect(entries[0]?.durationMs).toBe(5000);
  });

  it("resolves compiler build shards using only each matching type map", () => {
    const trace = JSON.stringify([
      { name: "instantiateType", cat: "checkTypes", dur: 1000, args: { typeId: 42 } },
    ]);
    const types = (display: string) => JSON.stringify([{ id: 42, display }]);
    withTempTraceDir(
      {
        "trace.json": trace,
        "types.json": types("Standalone"),
        "trace.17-1.json": trace,
        "types.17-1.json": types("BuildA"),
        "trace.17-2.json": JSON.stringify({ traceEvents: JSON.parse(trace) }),
        "types.17-2.json": types("BuildB"),
        "trace.17-3.json": trace,
      },
      (traceDir) => {
        expect(parseTraceDirectory(traceDir).map((entry) => entry.typeName)).toEqual([
          "Standalone", "BuildA", "BuildB", "<anonymous type>",
        ]);
      },
    );
  });

  it.each([
    ["trace.json", "types.json", "{"],
    ["trace.17-1.json", "types.17-1.json", "{"],
    ["trace.json", "types.json", "{}"],
    ["trace.17-1.json", "types.17-1.json", "[null, {}]"],
  ])("reports corrupted type map %s / %s (%s)", (traceName, mapName, mapContents) => {
    const trace = JSON.stringify([
      { name: "instantiateType", cat: "checkTypes", dur: 1000, args: { typeId: 42 } },
    ]);
    withTempTraceDir({ [traceName]: trace, [mapName]: mapContents }, (traceDir) => {
      expect(() => parseTraceDirectory(traceDir)).toThrow(path.join(traceDir, mapName));
    });
  });

  it.each([
    [{ id: 42, display: "ConflictingType" }, "duplicate type ID"],
    [null, "invalid type ID"],
    [{}, "invalid type ID"],
    [{ id: 0 }, "invalid type ID"],
    [{ id: -1 }, "invalid type ID"],
    [{ id: 1.5 }, "invalid type ID"],
    [{ id: "43" }, "invalid type ID"],
    [{ id: 9007199254740992 }, "invalid type ID"],
  ])("rejects partially corrupt type maps: %j", (badRecord, reason) => {
    const trace = JSON.stringify([
      { name: "instantiateType", cat: "checkTypes", dur: 1000, args: { typeId: 42 } },
    ]);
    withTempTraceDir({
      "trace.17-1.json": trace,
      "types.17-1.json": JSON.stringify([{ id: 42, display: "CorrectType" }, badRecord]),
    }, (traceDir) => {
      expect(() => parseTraceDirectory(traceDir)).toThrow(reason as string);
    });
  });

  it("does not load an unrelated default type map for numbered traces", () => {
    const trace = JSON.stringify([
      { name: "instantiateType", cat: "checkTypes", dur: 1000, args: { typeId: 42 } },
    ]);
    withTempTraceDir({
      "trace.17-1.json": trace,
      "types.17-1.json": JSON.stringify([{ id: 42, display: "BuildA" }]),
      "types.json": "{",
    }, (traceDir) => {
      expect(parseTraceDirectory(traceDir).map((entry) => entry.typeName)).toEqual(["BuildA"]);
    });
  });

  it("infers line number from file path and position", () => {
    const traceDir = path.resolve("fixtures/trace/id-map");
    const entries = parseTraceDirectory(traceDir);
    const checkExpression = entries.find((entry) => entry.kind === "check:checkExpression");

    expect(checkExpression?.file).toBe("src/app.ts");
    expect(checkExpression?.line).toBe(2);
  });

  it.each(["\n", "\r\n", "\r", "\u2028", "\u2029"])("infers compiler line numbers for %j", (separator) => {
    const source = ["a", "b", "c"].join(separator);
    const pos = 2 * (1 + separator.length);
    const trace = JSON.stringify([
      { name: "checkExpression", cat: "check", dur: 1000, args: { path: "line-offset.ts", pos } },
    ]);
    withTempTraceDir({ "trace.json": trace, "line-offset.ts": source }, (traceDir) => {
      expect(parseTraceDirectory(traceDir)[0]?.line).toBe(3);
    });
  });

  it.each(["utf8", "utf8-bom", "utf16le-bom", "utf16be-bom", "utf8-double-bom"])(
    "matches compiler offsets for %s source encoding",
    (encoding) => {
      const text = "const x = '🙂';\r\nconst y = 2;\u2028const z = 3;\n";
      const utf8 = Buffer.from(text, "utf8");
      const utf16 = Buffer.from(text, "utf16le");
      const bytes = encoding === "utf8" ? utf8
        : encoding === "utf8-bom" ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8])
        : encoding === "utf8-double-bom" ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf]), utf8])
        : encoding === "utf16le-bom" ? Buffer.concat([Buffer.from([0xff, 0xfe]), utf16])
        : Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(utf16).swap16()]);
      withTempTraceDir({ "encoded-source.ts": bytes }, (traceDir) => {
        const file = path.join(traceDir, "encoded-source.ts");
        const compilerText = ts.sys.readFile(file)!;
        const sf = ts.createSourceFile(file, compilerText, ts.ScriptTarget.Latest, true);
        const positions = Array.from({ length: compilerText.length + 2 }, (_, i) => i);
        fs.writeFileSync(path.join(traceDir, "trace.json"), JSON.stringify(positions.map(pos => ({
          name: "checkExpression", cat: "check", dur: 1000, args: { path: "encoded-source.ts", pos },
        }))));
        const expected = positions.map(pos => pos > compilerText.length
          ? undefined : ts.getLineAndCharacterOfPosition(sf, pos).line + 1);
        expect(parseTraceDirectory(traceDir).map(entry => entry.line)).toEqual(expected);
      });
    },
  );

  it("does not reuse stale source offsets across separate trace parses", () => {
    const trace = JSON.stringify([
      { name: "checkExpression", cat: "check", dur: 1000, args: { path: "changed.ts", pos: 4 } },
    ]);
    withTempTraceDir({ "trace.json": trace, "changed.ts": "abcdx" }, (traceDir) => {
      expect(parseTraceDirectory(traceDir)[0]?.line).toBe(1);
      fs.writeFileSync(path.join(traceDir, "changed.ts"), "a\nb\nx");
      expect(parseTraceDirectory(traceDir)[0]?.line).toBe(3);
    });
  });

  it.each([-1, 1.5, 100])("omits inferred line for invalid source offset %s", (pos) => {
    const trace = JSON.stringify([
      { name: "checkExpression", cat: "check", dur: 1000, args: { path: "offset.ts", pos } },
    ]);
    withTempTraceDir({ "trace.json": trace, "offset.ts": "a\nb" }, (traceDir) => {
      expect(parseTraceDirectory(traceDir)[0]?.line).toBeUndefined();
    });
  });

  it("accepts EOF offsets and preserves explicitly recorded line numbers", () => {
    const trace = JSON.stringify([
      { name: "checkExpression", cat: "check", dur: 1000, args: { path: "eof.ts", pos: 2 } },
      { name: "checkExpression", cat: "check", dur: 1000, args: { path: "eof.ts", pos: 100, line: 42 } },
    ]);
    withTempTraceDir({ "trace.json": trace, "eof.ts": "a\n" }, (traceDir) => {
      expect(parseTraceDirectory(traceDir).map((entry) => entry.line)).toEqual([2, 42]);
    });
  });

  it("ignores directories with JSON names in a trace folder", () => {
    const trace = JSON.stringify([
      { name: "instantiateType", cat: "checkTypes", dur: 1000, args: { typeName: "ValidType" } },
    ]);
    withTempTraceDir({ "trace.json": trace }, (traceDir) => {
      fs.mkdirSync(path.join(traceDir, "exports.json"));
      fs.mkdirSync(path.join(traceDir, "types.json"));
      expect(parseTraceDirectory(traceDir).map((entry) => entry.typeName)).toEqual(["ValidType"]);
    });
  });

  it("ignores malformed non-trace json files", () => {
    const traceDir = path.resolve("fixtures/trace/id-map");
    const entries = parseTraceDirectory(traceDir);

    expect(entries.length).toBeGreaterThan(0);
    expect(entries.some((entry) => entry.typeName.includes("UserWithPermissions"))).toBe(true);
  });

  it("ignores coarse file-level check events", () => {
    withTempTraceDir(
      {
        "trace.json": JSON.stringify({
          traceEvents: [
            {
              name: "checkSourceFile",
              cat: "check",
              dur: 3000000,
              args: { path: "src/app.ts" },
            },
            {
              name: "checkExpression",
              cat: "check",
              dur: 1000000,
              args: { path: "src/app.ts", pos: 0 },
            },
          ],
        }),
      },
      (traceDir) => {
        const entries = parseTraceDirectory(traceDir);

        expect(entries).toHaveLength(1);
        expect(entries[0]?.kind).toBe("check:checkExpression");
      },
    );
  });

  it("loads trace events from multiple json files", () => {
    withTempTraceDir(
      {
        "trace.json": JSON.stringify({
          traceEvents: [{ name: "checkTypeRelatedTo", cat: "checkTypes", dur: 1000, args: { typeName: "A" } }],
        }),
        "trace-part-2.json": JSON.stringify([
          { name: "instantiateType", cat: "checkTypes", dur: 2000, args: { typeName: "B" } },
        ]),
      },
      (traceDir) => {
        const entries = parseTraceDirectory(traceDir);

        expect(entries.map((entry) => entry.typeName)).toEqual(["A", "B"]);
      },
    );
  });

  it.each(["trace.json", "trace.17-2.json"])("rejects malformed %s instead of reporting partial timings", (name) => {
    const trace = JSON.stringify([
      { name: "instantiateType", cat: "checkTypes", dur: 1000, args: { typeName: "ValidType" } },
    ]);
    withTempTraceDir(
      { "trace.17-1.json": trace, [name]: "{" },
      (traceDir) => {
        expect(() => parseTraceDirectory(traceDir)).toThrow(`Failed to parse ${path.join(traceDir, name)}:`);
      },
    );
  });

  it.each([
    "null", "false", "0", '""', "{}", '{"traceEvents":{}}', "[{}]", '{"traceEvents":[null]}',
  ])("rejects compiler trace shards with an invalid event structure: %s", (invalidTrace) => {
    const trace = JSON.stringify([
      { name: "instantiateType", cat: "checkTypes", dur: 1000, args: { typeName: "ValidType" } },
    ]);
    for (const name of ["trace.json", "trace.17-2.json"]) {
      withTempTraceDir({ "trace.17-1.json": trace, [name]: invalidTrace }, (traceDir) => {
        expect(() => parseTraceDirectory(traceDir)).toThrow(`Invalid trace structure in ${path.join(traceDir, name)}:`);
      });
    }
  });

  it.each([null, 42, {}, { cat: "checkTypes", dur: 1000 }, { name: "broken", cat: 42 }])(
    "rejects a mixed valid and invalid compiler trace event: %j", (invalidEvent) => {
      const valid = { name: "instantiateType", cat: "checkTypes", dur: 1000, args: { typeName: "ValidType" } };
      for (const name of ["trace.json", "trace.17-2.json"]) {
        for (const wrapped of [false, true]) {
          const events = [valid, invalidEvent, valid];
          withTempTraceDir({ [name]: JSON.stringify(wrapped ? { traceEvents: events } : events) }, (traceDir) => {
            expect(() => parseTraceDirectory(traceDir)).toThrow(/Invalid trace structure.*event 2/);
          });
        }
      }
    },
  );

  it("accepts structurally valid compiler metadata and untimed events", () => {
    withTempTraceDir({
      "trace.json": JSON.stringify([
        { name: "process_name", cat: "__metadata", ph: "M", args: { name: "tsc" } },
        { name: "checkSourceFile", cat: "check", ph: "B" },
        { name: "instantiateType", dur: 5000, args: { typeName: "ValidType" } },
        { name: "checkSourceFile", cat: "check", ph: "E" },
      ]),
    }, (traceDir) => {
      expect(parseTraceDirectory(traceDir).map((entry) => entry.typeName)).toEqual(["ValidType"]);
    });
  });

  it("allows empty compiler shards and unrelated JSON alongside valid events", () => {
    const trace = JSON.stringify([
      { name: "instantiateType", cat: "checkTypes", dur: 1000, args: { typeName: "ValidType" } },
    ]);
    withTempTraceDir({
      "trace.json": "[]",
      "trace.17-1.json": trace,
      "trace.17-2.json": '{"traceEvents":[]}',
      "report.json": '{"top":[]}',
      "trace-notes.json": '{"notes":"not a compiler shard"}',
    }, (traceDir) => {
      expect(parseTraceDirectory(traceDir).map((entry) => entry.typeName)).toEqual(["ValidType"]);
    });
  });

  it("throws a parse error when all trace files are malformed", () => {
    withTempTraceDir(
      {
        "trace.json": "{",
      },
      (traceDir) => {
        expect(() => parseTraceDirectory(traceDir)).toThrow(/Failed to parse .*trace\.json/);
      },
    );
  });
});

function withTempTraceDir(files: Record<string, string | Buffer>, run: (traceDir: string) => void): void {
  const traceDir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-why-slow-"));

  try {
    for (const [relativePath, contents] of Object.entries(files)) {
      const filePath = path.join(traceDir, relativePath);
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, contents);
    }

    run(traceDir);
  } finally {
    fs.rmSync(traceDir, { recursive: true, force: true });
  }
}
