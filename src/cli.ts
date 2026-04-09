#!/usr/bin/env node
import fs from "node:fs";
import { Command } from "commander";
import { parseTraceDirectory } from "./parser.js";
import { analyzeSlowTypes } from "./analyzer.js";
import { renderOutput, type OutputFormat } from "./output.js";

const program = new Command();

program
  .name("ts-why-slow")
  .description("Find slow TypeScript types from tsc --generateTrace output")
  .argument("<traceDir>", "path to trace output directory")
  .option("-t, --top <n>", "show top N slow types", "10")
  .option("--min-ms <n>", "minimum total milliseconds to include", "1")
  .option("--format <format>", "output format: table|json|md", "table")
  .option("-o, --output <file>", "write output to file instead of stdout")
  .option("--no-color", "disable color output")
  .action(
    (traceDir: string, options: { top: string; minMs: string; format: OutputFormat; output?: string; color: boolean }) => {
    const top = parsePositiveInt(options.top, 10);
    const minMs = parsePositiveInt(options.minMs, 1);
    const format = normalizeFormat(options.format);

    const entries = parseTraceDirectory(traceDir);
    const result = analyzeSlowTypes(entries, { top, minMs });
    const output = renderOutput(result, format, options.color);

    if (options.output) {
      fs.writeFileSync(options.output, `${output}\n`, "utf8");
      process.stdout.write(`Report written to ${options.output}\n`);
      return;
    }

    process.stdout.write(`${output}\n`);
  },
  );

program.parse();

function parsePositiveInt(raw: string, fallback: number): number {
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return value;
}

function normalizeFormat(raw: string): OutputFormat {
  if (raw === "json") {
    return "json";
  }

  if (raw === "md") {
    return "md";
  }

  return "table";
}
