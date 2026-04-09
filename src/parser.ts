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

interface TypeInfo {
  id: number;
  display?: string;
  symbolName?: string;
  intrinsicName?: string;
}

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

const TYPE_NAME_KEYS = ["typeName", "type", "targetType", "symbolName", "name", "aliasName"];
const FILE_KEYS = ["file", "path", "fileName", "sourceFile"];
const LINE_KEYS = ["line", "lineNumber", "startLine"];
const CHAR_KEYS = ["character", "column", "startCharacter", "startCol"];
const TYPE_ID_KEYS = ["typeId", "targetId", "sourceId", "id", "objectTypeId", "sourceTypeId", "targetTypeId"];
const INCLUDED_CATEGORIES = new Set(["check", "checktypes", "instantiation"]);
const EXCLUDED_CATEGORIES = new Set(["__metadata", "program", "parse", "bind", "emit"]);

const lineMapCache = new Map<string, number[]>();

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

  const typeMap = loadTypesMap(jsonFiles);
  const allEvents = loadTraceEvents(jsonFiles);

  if (allEvents.length === 0) {
    throw new Error(`No trace events found in ${traceDir}. Expected trace.json from tsc --generateTrace.`);
  }

  return allEvents
    .map((event) => mapEventToTiming(event, typeMap, traceDir))
    .filter((item): item is ParsedTypeTiming => item !== null);
}

function loadTraceEvents(jsonFiles: string[]): unknown[] {
  const allEvents: unknown[] = [];
  const traceJson = jsonFiles.find((filePath) => path.basename(filePath).toLowerCase() === "trace.json");
  const candidates = traceJson
    ? [traceJson]
    : jsonFiles.filter((filePath) => path.basename(filePath).toLowerCase() !== "types.json");

  for (const filePath of candidates) {
    const parsed = tryParseJson(filePath);
    if (!parsed) {
      continue;
    }

    if (Array.isArray(parsed)) {
      if (parsed.some(isTraceEventLike)) {
        allEvents.push(...parsed);
      }
      continue;
    }

    if (isRecord(parsed) && Array.isArray(parsed.traceEvents)) {
      allEvents.push(...parsed.traceEvents);
    }
  }
  return allEvents;
}

function loadTypesMap(jsonFiles: string[]): Map<number, TypeInfo> {
  const typeMap = new Map<number, TypeInfo>();
  const typesFile = jsonFiles.find((filePath) => path.basename(filePath).toLowerCase() === "types.json");
  if (!typesFile) {
    return typeMap;
  }

  const raw = fs.readFileSync(typesFile, "utf8");
  const parsed = tryParseJson(typesFile);
  if (!Array.isArray(parsed)) {
    return typeMap;
  }

  for (const item of parsed) {
    if (!isRecord(item)) {
      continue;
    }

    const id = numberOrUndefined(item.id);
    if (id === undefined) {
      continue;
    }

    typeMap.set(id, {
      id,
      display: stringOrUndefined(item.display),
      symbolName: stringOrUndefined(item.symbolName),
      intrinsicName: stringOrUndefined(item.intrinsicName),
    });
  }

  return typeMap;
}

function tryParseJson(filePath: string): JsonValue | undefined {
  const raw = fs.readFileSync(filePath, "utf8");
  try {
    return JSON.parse(raw) as JsonValue;
  } catch {
    return undefined;
  }
}

function safeJsonParse(raw: string, filePath: string): JsonValue {
  try {
    return JSON.parse(raw) as JsonValue;
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Unknown parse error";
    throw new Error(`Failed to parse ${filePath}: ${reason}`);
  }
}

function mapEventToTiming(
  event: unknown,
  typeMap: Map<number, TypeInfo>,
  traceDir: string,
): ParsedTypeTiming | null {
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

  const durationMs = durationRaw / 1000;

  const args = isRecord(event.args) ? event.args : undefined;
  const typeName =
    extractTypeName(args) ??
    extractTypeNameFromTypeIds(name, args, typeMap) ??
    inferTypeFromName(name) ??
    "<anonymous type>";
  const location = extractLocation(args, traceDir);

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
  const normalizedCat = cat.toLowerCase();

  if (EXCLUDED_CATEGORIES.has(normalizedCat)) {
    return false;
  }

  if (INCLUDED_CATEGORIES.has(normalizedCat)) {
    return true;
  }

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

function extractLocation(args: Record<string, unknown> | undefined, traceDir: string): {
  file?: string;
  line?: number;
  character?: number;
} {
  if (!args) {
    return {};
  }

  const file = normalizeFilePath(findFirstStringByKeys(args, FILE_KEYS), traceDir);
  const explicitLine = findFirstNumberByKeys(args, LINE_KEYS);
  const pos = findFirstNumberByKeys(args, ["pos", "start", "startPos"]);
  const line = explicitLine ?? inferLineFromPos(file, pos);
  const character = findFirstNumberByKeys(args, CHAR_KEYS);

  return { file, line, character };
}

function normalizeFilePath(input: string | undefined, traceDir: string): string | undefined {
  if (!input) {
    return undefined;
  }

  if (path.isAbsolute(input)) {
    return input;
  }

  return path.resolve(traceDir, input.replace(/\\/g, "/"));
}

function inferLineFromPos(file: string | undefined, pos: number | undefined): number | undefined {
  if (!file || pos === undefined || pos < 0) {
    return undefined;
  }

  const starts = getLineStarts(file);
  if (!starts || starts.length === 0) {
    return undefined;
  }

  let low = 0;
  let high = starts.length - 1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const value = starts[mid] ?? 0;
    if (value <= pos) {
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return high + 1;
}

function getLineStarts(file: string): number[] | undefined {
  const cached = lineMapCache.get(file);
  if (cached) {
    return cached;
  }

  try {
    const text = fs.readFileSync(file, "utf8");
    const starts = [0];
    for (let i = 0; i < text.length; i += 1) {
      if (text.charCodeAt(i) === 10) {
        starts.push(i + 1);
      }
    }
    lineMapCache.set(file, starts);
    return starts;
  } catch {
    return undefined;
  }
}

function extractTypeNameFromTypeIds(
  eventName: string,
  args: Record<string, unknown> | undefined,
  typeMap: Map<number, TypeInfo>,
): string | undefined {
  if (!args || typeMap.size === 0) {
    return undefined;
  }

  const sourceId = findFirstNumberByKeys(args, ["sourceId", "sourceTypeId"]);
  const targetId = findFirstNumberByKeys(args, ["targetId", "targetTypeId"]);

  const sourceName = sourceId !== undefined ? formatTypeName(typeMap.get(sourceId)) : undefined;
  const targetName = targetId !== undefined ? formatTypeName(typeMap.get(targetId)) : undefined;

  if (eventName === "structuredTypeRelatedTo" && sourceName && targetName) {
    return `${sourceName} -> ${targetName}`;
  }

  if (sourceName && !isAnonymousTypeName(sourceName)) {
    return sourceName;
  }

  if (targetName && !isAnonymousTypeName(targetName)) {
    return targetName;
  }

  for (const key of TYPE_ID_KEYS) {
    const id = findFirstValueByKey(args, key);
    if (typeof id !== "number") {
      continue;
    }

    const resolved = formatTypeName(typeMap.get(id));
    if (resolved) {
      return resolved;
    }
  }

  return undefined;
}

function formatTypeName(info: TypeInfo | undefined): string | undefined {
  if (!info) {
    return undefined;
  }

  if (info.display && info.display.trim().length > 0 && info.display !== "{}") {
    return info.display;
  }

  if (info.symbolName && info.symbolName.trim().length > 0 && info.symbolName !== "__type") {
    return info.symbolName;
  }

  if (info.intrinsicName && info.intrinsicName.trim().length > 0) {
    return info.intrinsicName;
  }

  if (info.display && info.display.trim().length > 0) {
    return info.display;
  }

  return undefined;
}

function isAnonymousTypeName(name: string): boolean {
  const trimmed = name.trim().toLowerCase();
  return trimmed === "{}" || trimmed === "object" || trimmed === "<anonymous type>";
}

function isTraceEventLike(input: unknown): boolean {
  if (!isRecord(input)) {
    return false;
  }

  return typeof input.name === "string" && (typeof input.cat === "string" || input.cat === undefined);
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
