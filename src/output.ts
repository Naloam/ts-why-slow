import Table from "cli-table3";
import chalk from "chalk";
import { Chalk } from "chalk";
import stringWidth from "string-width";
import type { AnalysisResult } from "./types.js";

export type OutputFormat = "table" | "json" | "md";

export function renderOutput(result: AnalysisResult, format: OutputFormat, color: boolean): string {
  if (format === "json") {
    // JSON already escapes C0; escape DEL/C1 as JSON Unicode sequences too.
    return JSON.stringify(result, null, 2).replace(/[\u007f-\u009f]/g,
      (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
  }

  if (format === "md") {
    return renderMarkdown(result);
  }

  const paint = color ? chalk : new Chalk({ level: 0 });
  const lines: string[] = [];

  lines.push(`${paint.bold("🐢 Top slow types in your project:")}\n`);

  if (result.top.length === 0) {
    lines.push("  No slow type records found with current filters.");
  } else {
    const maxMs = Math.max(...result.top.map((item) => item.durationMs), 1);
    const table = new Table({
      head: ["#", "Type", "Location", "Duration", "Share", "Hits", "Heat"],
      style: color ? { compact: true, head: ["cyan"] } : { compact: true, head: [], border: [] },
      colWidths: [5, 42, 36, 12, 9, 7, 14],
      wordWrap: true,
      chars: {
        top: "",
        "top-mid": "",
        "top-left": "",
        "top-right": "",
        bottom: "",
        "bottom-mid": "",
        "bottom-left": "",
        "bottom-right": "",
        left: "",
        "left-mid": "",
        mid: "",
        "mid-mid": "",
        right: "",
        "right-mid": "",
        middle: " ",
      },
    });

    result.top.forEach((item, index) => {
      const share = result.totalDurationMs > 0 ? (item.durationMs / result.totalDurationMs) * 100 : 0;
      table.push([
        `${index + 1}`,
        escapeControlCharacters(item.typeName),
        escapeControlCharacters(formatLocation(item.location?.file, item.location?.line)),
        `${Math.round(item.durationMs).toLocaleString()}ms`,
        `${share.toFixed(1)}%`,
        `${item.occurrences}`,
        heatBar(item.durationMs, maxMs),
      ]);
    });

    lines.push(indent(table.toString(), 2));
  }

  if (result.suggestions.length > 0) {
    lines.push("\n💡 Suggestions:");
    for (const suggestion of result.suggestions) {
      lines.push(`  - ${escapeControlCharacters(suggestion.typeName)}: ${escapeControlCharacters(suggestion.advice)}`);
    }
  }

  const rendered = lines.join("\n");
  return color ? rendered : stripAnsi(rendered);
}

function renderMarkdown(result: AnalysisResult): string {
  const lines: string[] = [];
  lines.push("# ts-why-slow report");
  lines.push("");
  lines.push(`Generated at: ${new Date().toISOString()}`);
  lines.push("");

  if (result.top.length === 0) {
    lines.push("No slow type records found with current filters.");
  } else {
    lines.push("## Top slow types");
    lines.push("");
    lines.push("| # | Type | Location | Duration | Share | Hits |");
    lines.push("|---:|---|---|---:|---:|---:|");

    for (let index = 0; index < result.top.length; index += 1) {
      const item = result.top[index];
      const share = result.totalDurationMs > 0 ? (item.durationMs / result.totalDurationMs) * 100 : 0;
      lines.push(
        `| ${index + 1} | ${escapeMd(item.typeName)} | ${escapeMd(formatLocation(item.location?.file, item.location?.line))} | ${Math.round(item.durationMs).toLocaleString()}ms | ${share.toFixed(1)}% | ${item.occurrences} |`,
      );
    }
  }

  if (result.suggestions.length > 0) {
    lines.push("");
    lines.push("## Suggestions");
    lines.push("");
    for (const suggestion of result.suggestions) {
      lines.push(`- **${escapeMd(suggestion.typeName)}**: ${escapeMd(suggestion.advice)}`);
    }
  }

  return lines.join("\n");
}

// Escape only data fields before formatting, preserving the formatter's own
// line breaks and optional coloring. A trace may contain real control bytes.
export function escapeControlCharacters(input: string): string {
  return input.replace(/[\u0000-\u001f\u007f-\u009f]/g,
    (char) => `\\x${char.charCodeAt(0).toString(16).padStart(2, "0")}`);
}

function escapeMd(input: string): string {
  // Trace labels are literal text, not Markdown or HTML. Entities also keep
  // pipe and backslash combinations from changing the GFM table structure.
  return escapeControlCharacters(input.replace(/\r\n|[\r\n]/g, " "))
    .replace(/[&<>\\|*_\[\]`~]/g, (char) => {
      if (char === "&") return "&amp;";
      if (char === "<") return "&lt;";
      if (char === ">") return "&gt;";
      return `&#${char.charCodeAt(0)};`;
    });
}

function heatBar(ms: number, maxMs: number): string {
  const maxWidth = 12;
  const ratio = Math.max(0.05, Math.min(1, ms / maxMs));
  const filled = Math.max(1, Math.round(ratio * maxWidth));
  return "█".repeat(filled);
}

function formatLocation(file?: string, line?: number): string {
  if (!file) {
    return "(unknown)";
  }

  if (line === undefined) {
    return file;
  }

  return `${file}:${line}`;
}

function indent(input: string, spaces: number): string {
  const pad = " ".repeat(spaces);
  return input
    .split("\n")
    .map((line) => pad + line)
    .join("\n");
}

export function estimateDisplayWidth(text: string): number {
  return stringWidth(text);
}

function stripAnsi(input: string): string {
  return input.replace(/\u001B\[[0-9;]*m/g, "");
}
