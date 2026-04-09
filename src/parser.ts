import fs from "node:fs";
import path from "node:path";

export interface ParsedTypeTiming {
  typeName: string;
  durationMs: number;
  file?: string;
  line?: number;
  character?: number;
  kind: string;
}

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

const TYPE_NAME_KEYS = ["typeName", "type", "targetType", "symbolName", "name", "aliasName"];
const FILE_KEYS = ["file", "path", "fileName", "sourceFile"];
const LINE_KEYS = ["line", "lineNumber", "startLine"];
const CHAR_KEYS = ["character", "column", "startCharacter", "startCol"];

export function parseTraceDirectory(traceDir: string): ParsedTypeTiming[] {
  const stats = fs.statSync(traceDir, { throwIfNoEntry: false });
  if (!stats || !stats.isDirectory()) {
    throw new Error(`Trace directory not found: ${traceDir}`);
  }

  const jsonFiles = fs
    .readdirSync(traceDir)
    .filter((entry) => entry.endsWith(".json"))
    .map((entry) => path.join(traceDir, entry));

  if (jsonFiles.length === 0) {
    throw new Error(`No JSON trace files found in ${traceDir}`);
  }

  const allEvents: unknown[] = [];
  for (const filePath of jsonFiles) {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = safeJsonParse(raw, filePath);
    if (Array.isArray(parsed)) {
      allEvents.push(...parsed);
      continue;
    }

    if (isRecord(parsed) && Array.isArray(parsed.traceEvents)) {
      allEvents.push(...parsed.traceEvents);
      continue;
    }
  }

  return allEvents.map(mapEventToTiming).filter((item): item is ParsedTypeTiming => item !== null);
}

function safeJsonParse(raw: string, filePath: string): JsonValue {
  try {
    return JSON.parse(raw) as JsonValue;
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Unknown parse error";
    throw new Error(`Failed to parse ${filePath}: ${reason}`);
  }
}

function mapEventToTiming(event: unknown): ParsedTypeTiming | null {
  if (!isRecord(event)) {
    return null;
  }

  const name = stringOrUndefined(event.name) ?? "unknown";
  const category = stringOrUndefined(event.cat) ?? "unknown";
  const kind = `${category}:${name}`;

  if (!looksLikeTypeCheckEvent(name, category, event.args)) {
    return null;
  }

  const durationRaw = numberOrUndefined(event.dur) ?? numberOrUndefined(event.duration) ?? 0;
  if (durationRaw <= 0) {
    return null;
  }

  const durationMs = durationRaw > 100 ? durationRaw / 1000 : durationRaw;

  const args = isRecord(event.args) ? event.args : undefined;
  const typeName = extractTypeName(args) ?? inferTypeFromName(name) ?? "<anonymous type>";
  const location = extractLocation(args);

  return {
    typeName,
    durationMs,
    file: location.file,
    line: location.line,
    character: location.character,
    kind,
  };
}

function looksLikeTypeCheckEvent(name: string, cat: string, args: unknown): boolean {
  const hay = `${name} ${cat}`.toLowerCase();
  if (hay.includes("check") || hay.includes("type") || hay.includes("instantiate")) {
    return true;
  }

  if (isRecord(args)) {
    const maybeType = TYPE_NAME_KEYS.some((key) => typeof findFirstValueByKey(args, key) === "string");
    return maybeType;
  }

  return false;
}

function inferTypeFromName(name: string): string | undefined {
  const match = name.match(/(?:for|of|type)\s+([A-Za-z0-9_<>,|&\[\]\s.?:]+)/i);
  return match?.[1]?.trim();
}

function extractTypeName(args: Record<string, unknown> | undefined): string | undefined {
  if (!args) {
    return undefined;
  }

  for (const key of TYPE_NAME_KEYS) {
    const found = findFirstValueByKey(args, key);
    if (typeof found === "string" && found.trim().length > 0) {
      return found.trim();
    }
  }

  return undefined;
}

function extractLocation(args: Record<string, unknown> | undefined): {
  file?: string;
  line?: number;
  character?: number;
} {
  if (!args) {
    return {};
  }

  const file = findFirstStringByKeys(args, FILE_KEYS);
  const line = findFirstNumberByKeys(args, LINE_KEYS);
  const character = findFirstNumberByKeys(args, CHAR_KEYS);

  return { file, line, character };
}

function findFirstStringByKeys(input: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const found = findFirstValueByKey(input, key);
    if (typeof found === "string" && found.length > 0) {
      return found;
    }
  }
  return undefined;
}

function findFirstNumberByKeys(input: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const found = findFirstValueByKey(input, key);
    if (typeof found === "number" && Number.isFinite(found)) {
      return found;
    }
  }
  return undefined;
}

function findFirstValueByKey(input: unknown, targetKey: string): unknown {
  if (!isRecord(input)) {
    return undefined;
  }

  if (targetKey in input) {
    return input[targetKey];
  }

  for (const value of Object.values(input)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = findFirstValueByKey(item, targetKey);
        if (found !== undefined) {
          return found;
        }
      }
    } else {
      const found = findFirstValueByKey(value, targetKey);
      if (found !== undefined) {
        return found;
      }
    }
  }

  return undefined;
}

function numberOrUndefined(input: unknown): number | undefined {
  return typeof input === "number" && Number.isFinite(input) ? input : undefined;
}

function stringOrUndefined(input: unknown): string | undefined {
  return typeof input === "string" ? input : undefined;
}

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}
