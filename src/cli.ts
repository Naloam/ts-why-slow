#!/usr/bin/env node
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
  .option("--format <format>", "output format: table|json", "table")
  .option("--no-color", "disable color output")
  .action((traceDir: string, options: { top: string; minMs: string; format: OutputFormat; color: boolean }) => {
    const top = parsePositiveInt(options.top, 10);
    const minMs = parsePositiveInt(options.minMs, 1);
    const format = normalizeFormat(options.format);

    const entries = parseTraceDirectory(traceDir);
    const result = analyzeSlowTypes(entries, { top, minMs });
    const output = renderOutput(result, format, options.color);

    process.stdout.write(`${output}\n`);
  });

program.parse();

function parsePositiveInt(raw: string, fallback: number): number {
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return value;
}

function normalizeFormat(raw: string): OutputFormat {
  return raw === "json" ? "json" : "table";
}
