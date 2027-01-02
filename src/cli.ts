#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Command } from "commander";
import { isCompilerArtifactName, parseTraceDirectoryWithInputs } from "./parser.js";
import { analyzeSlowTypes } from "./analyzer.js";
import { escapeControlCharacters, renderOutput, type OutputFormat } from "./output.js";

interface CliOptions {
  top: string;
  minMs: string;
  format: string;
  output?: string;
  color: boolean;
}

export function createProgram(): Command {
  return new Command()
    .name("ts-why-slow")
    .description("Find slow TypeScript types from tsc --generateTrace output")
    .argument("<traceDir>", "path to trace output directory")
    .option("-t, --top <n>", "show top N slow types", "10")
    .option("--min-ms <n>", "minimum total milliseconds to include", "1")
    .option("--format <format>", "output format: table|json|md", "table")
    .option("-o, --output <file>", "write output to file instead of stdout")
    .option("--no-color", "disable color output")
    .action((traceDir: string, options: CliOptions) => {
      executeCli(traceDir, options);
    });
}

export function runCli(argv: string[] = process.argv): number {
  try {
    createProgram().parse(argv);
    return 0;
  } catch (error) {
    process.stderr.write(`${escapeControlCharacters(formatCliError(error))}\n`);
    return 1;
  }
}

function executeCli(traceDir: string, options: CliOptions): void {
  const top = parsePositiveInt(options.top, "--top");
  const minMs = parseNonNegativeNumber(options.minMs, "--min-ms");
  const format = normalizeFormat(options.format);

  const { entries, inputFiles } = parseTraceDirectoryWithInputs(traceDir);
  const result = analyzeSlowTypes(entries, { top, minMs });
  const output = renderOutput(result, format, options.output ? false : options.color);

  if (options.output) {
    assertOutputIsNotAnInput(options.output, inputFiles, traceDir);
    fs.writeFileSync(options.output, `${output}\n`, "utf8");
    process.stdout.write(`Report written to ${escapeControlCharacters(options.output)}\n`);
    return;
  }

  process.stdout.write(`${output}\n`);
}

function assertOutputIsNotAnInput(outputPath: string, inputFiles: Set<string>, traceDir: string): void {
  const outputStat = fs.statSync(outputPath, { bigint: true, throwIfNoEntry: false });
  if (!outputStat) {
    // A dangling link can create a compiler artifact under an unrelated name.
    // Do not follow an unresolved output link to a new file.
    if (fs.lstatSync(outputPath, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`Refusing to write through dangling output symlink: ${outputPath}`);
    }
    assertOutputIsNotReservedArtifact(outputPath, traceDir);
    return;
  }

  const resolvedOutput = fs.realpathSync(outputPath);
  for (const inputPath of inputFiles) {
    const inputStat = fs.statSync(inputPath, { bigint: true });
    const sameFile =
      (outputStat.ino !== 0n && outputStat.ino === inputStat.ino && outputStat.dev === inputStat.dev) ||
      resolvedOutput === fs.realpathSync(inputPath);
    if (sameFile) {
      throw new Error(`Refusing to overwrite trace input: ${inputPath} (output: ${outputPath})`);
    }
  }
  assertOutputIsNotReservedArtifact(outputPath, traceDir);
  // Existing symlinks may refer to a reserved path under a different name.
  assertOutputIsNotReservedArtifact(resolvedOutput, traceDir);
}

function assertOutputIsNotReservedArtifact(outputPath: string, traceDir: string): void {
  if (!isCompilerArtifactName(path.basename(outputPath))) return;

  // Resolve the parent rather than the leaf: the report may not exist yet.
  // Keep path.dirname's original path components to resolve directory aliases.
  const outputParent = fs.realpathSync.native(path.dirname(outputPath));
  const resolvedTrace = fs.realpathSync.native(path.resolve(traceDir));
  const parentStat = fs.statSync(outputParent, { bigint: true });
  const traceStat = fs.statSync(resolvedTrace, { bigint: true });
  const sameDirectory =
    path.relative(resolvedTrace, outputParent) === "" ||
    (parentStat.ino !== 0n && parentStat.ino === traceStat.ino && parentStat.dev === traceStat.dev);
  if (sameDirectory) {
    throw new Error(`Refusing to write report to reserved compiler artifact: ${outputPath}`);
  }
}

function parsePositiveInt(raw: string, optionName: string): number {
  const input = raw.trim();
  const value = Number(input);
  if (!/^\+?\d+$/.test(input) || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${optionName} must be a positive integer. Received: ${raw}`);
  }
  return value;
}

function parseNonNegativeNumber(raw: string, optionName: string): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${optionName} must be a non-negative number. Received: ${raw}`);
  }
  return value;
}

function normalizeFormat(raw: string): OutputFormat {
  const normalized = raw.toLowerCase();
  if (normalized === "json" || normalized === "md" || normalized === "table") {
    return normalized;
  }

  throw new Error(`--format must be one of: table, json, md. Received: ${raw}`);
}

function formatCliError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isDirectExecution(metaUrl: string): boolean {
  const entryPoint = process.argv[1];
  if (!entryPoint) {
    return false;
  }

  const absolutePath = path.resolve(entryPoint);
  if (metaUrl === pathToFileURL(absolutePath).href) {
    return true;
  }

  // npm links node_modules/.bin to the packaged file on Unix.
  try {
    return metaUrl === pathToFileURL(fs.realpathSync(absolutePath)).href;
  } catch {
    return false;
  }
}

if (isDirectExecution(import.meta.url)) {
  process.exitCode = runCli();
}
