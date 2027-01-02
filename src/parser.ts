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
const FILE_KEY_SET = new Set(FILE_KEYS);
const LINE_KEYS = ["line", "lineNumber", "startLine"];
const CHAR_KEYS = ["character", "column", "startCharacter", "startCol"];
const TYPE_ID_KEYS = ["typeId", "targetId", "sourceId", "id", "objectTypeId", "sourceTypeId", "targetTypeId"];
const INCLUDED_CATEGORIES = new Set(["checktypes", "instantiation"]);
const EXCLUDED_CATEGORIES = new Set(["__metadata", "program", "parse", "bind", "emit"]);
const EXCLUDED_EVENT_NAME_PATTERNS = [/sourcefile/i, /program/i];
const CHECK_EVENT_NAME_PATTERNS = [/expression/i, /relation/i, /signature/i, /assign/i, /instantiat/i, /type/i];

const NUMBERED_TRACE = /^trace\.(\d+(?:-\d+)?)\.json$/i;
const TYPE_MAP_FILE = /^types(?:\.\d+(?:-\d+)?)?\.json$/i;
const COMPILER_TRACE_METADATA = "legend.json";

/** Names reserved for compiler-generated trace, type-map and metadata files. */
export function isCompilerArtifactName(fileName: string): boolean {
  const name = fileName.toLowerCase();
  return name === "trace.json" || NUMBERED_TRACE.test(name) ||
    TYPE_MAP_FILE.test(name) || name === COMPILER_TRACE_METADATA;
}

interface SourceLineMap {
  starts: number[];
  length: number;
}

type LineMapCache = Map<string, SourceLineMap | undefined>;

export function parseTraceDirectory(traceDir: string): ParsedTypeTiming[] {
  return parseTraceDirectoryWithInputs(traceDir).entries;
}

export function parseTraceDirectoryWithInputs(traceDir: string): {
  entries: ParsedTypeTiming[];
  inputFiles: Set<string>;
} {
  const resolvedTraceDir = path.resolve(traceDir);
  const stats = fs.statSync(resolvedTraceDir, { throwIfNoEntry: false });
  if (!stats || !stats.isDirectory()) {
    throw new Error(`Trace directory not found: ${traceDir}`);
  }

  const jsonFiles = fs
    .readdirSync(resolvedTraceDir, { withFileTypes: true })
    .filter((entry) => entry.name.endsWith(".json") &&
      (entry.isFile() || (entry.isSymbolicLink() && isReadableFile(path.join(resolvedTraceDir, entry.name)))))
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right))
    .map((entry) => path.join(resolvedTraceDir, entry));

  if (jsonFiles.length === 0) {
    throw new Error(`No JSON trace files found in ${traceDir}`);
  }

  const inputFiles = new Set(jsonFiles.filter((file) => isCompilerArtifactName(path.basename(file))));
  const filesByName = new Map(jsonFiles.map((file) => [path.basename(file).toLowerCase(), file]));
  const defaultTypesFile = filesByName.get("types.json");
  let defaultTypes: Map<number, TypeInfo> | undefined;
  const entries: ParsedTypeTiming[] = [];
  const lineMapCache: LineMapCache = new Map();
  const sourceReferences = new Set<string>();
  const parseErrors: Error[] = [];
  let sawEvents = false;

  const candidates = jsonFiles.filter((file) => {
    const name = path.basename(file);
    return !TYPE_MAP_FILE.test(name) && name.toLowerCase() !== COMPILER_TRACE_METADATA;
  }).sort(compareTraceFiles);

  for (const filePath of candidates) {
    const name = path.basename(filePath).toLowerCase();
    const isCompilerTrace = name === "trace.json" || NUMBERED_TRACE.test(name);
    const parsed = tryReadJsonFile(filePath);
    if (parsed.error) {
      // A damaged compiler shard must not silently disappear from aggregate timings.
      if (isCompilerTrace) throw parsed.error;
      if (isTraceLikeFile(filePath)) {
        inputFiles.add(filePath);
        parseErrors.push(parsed.error);
      }
      continue;
    }

    let events: unknown[] | undefined;
    if (Array.isArray(parsed.value) && (isCompilerTrace || parsed.value.some(isTraceEventLike))) {
      events = parsed.value;
    } else if (isRecord(parsed.value) && Array.isArray(parsed.value.traceEvents)) {
      events = parsed.value.traceEvents;
    }

    // Do not silently discard damaged records or attribute their durations to
    // an anonymous type just because a different record in the shard is valid.
    // Empty shards and valid untimed/metadata events remain allowed.
    if (isCompilerTrace) {
      if (!events) {
        throw new Error(`Invalid trace structure in ${filePath}: expected an array of trace events or a traceEvents array.`);
      }
      const invalidIndex = events.findIndex((event) => !isTraceEventLike(event));
      if (invalidIndex !== -1) {
        throw new Error(`Invalid trace structure in ${filePath}: invalid event ${invalidIndex + 1}.`);
      }
    }
    if (!events) continue;

    inputFiles.add(filePath);
    if (events.length === 0) continue;
    sawEvents = true;

    // Each build project starts its own compiler type ID space.
    const suffix = NUMBERED_TRACE.exec(path.basename(filePath))?.[1];
    const typeMap = suffix
      ? loadTypesMap(filesByName.get(`types.${suffix}.json`))
      : (defaultTypes ??= loadTypesMap(defaultTypesFile));
    for (const event of events) {
      const entry = mapEventToTiming(event, typeMap, resolvedTraceDir, lineMapCache, sourceReferences);
      if (entry) entries.push(entry);
    }
  }

  if (!sawEvents) {
    if (parseErrors.length > 0) throw parseErrors[0];
    throw new Error(`No trace events found in ${traceDir}. Expected trace.json from tsc --generateTrace.`);
  }

  // Resolve each distinct raw source reference, including those from parse,
  // bind, program and untimed events that do not contribute to the report.
  // This protects a compiler input even if it had no expensive type checks.
  for (const reference of sourceReferences) {
    const file = resolveSourceFilePath(reference, resolvedTraceDir)?.lookupPath;
    if (file && isReadableFile(file)) inputFiles.add(file);
  }

  // A source file successfully read for line inference is an input too.
  // Even if its requested offset was invalid, report output must not overwrite it.
  for (const [file, lineMap] of lineMapCache) {
    if (lineMap) inputFiles.add(file);
  }
  return { entries, inputFiles };
}

function loadTypesMap(typesFile: string | undefined): Map<number, TypeInfo> {
  const typeMap = new Map<number, TypeInfo>();
  if (!typesFile) return typeMap;

  const parsed = tryReadJsonFile(typesFile);
  if (parsed.error) throw parsed.error;
  if (!Array.isArray(parsed.value)) {
    throw new Error(`Invalid type map structure in ${typesFile}: expected an array of type records.`);
  }

  for (const [index, item] of parsed.value.entries()) {
    const id = isRecord(item) ? numberOrUndefined(item.id) : undefined;
    // Compiler type IDs are positive integers unique within each type map.
    // Reject damaged records instead of silently overwriting or dropping
    // mappings, which would attribute measured timings to the wrong type.
    if (id === undefined || !Number.isSafeInteger(id) || id <= 0 || !isRecord(item)) {
      throw new Error(`Invalid type map structure in ${typesFile}: invalid type ID at record ${index + 1}.`);
    }
    if (typeMap.has(id)) {
      throw new Error(`Invalid type map structure in ${typesFile}: duplicate type ID ${id} at record ${index + 1}.`);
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

function tryReadJsonFile(filePath: string): { value?: JsonValue; error?: Error } {
  const raw = fs.readFileSync(filePath, "utf8");
  try {
    return { value: JSON.parse(raw) as JsonValue };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Unknown parse error";
    return { error: new Error(`Failed to parse ${filePath}: ${reason}`) };
  }
}

function mapEventToTiming(
  event: unknown,
  typeMap: Map<number, TypeInfo>,
  traceDir: string,
  lineMapCache: LineMapCache,
  sourceReferences: Set<string>,
): ParsedTypeTiming | null {
  if (!isRecord(event)) {
    return null;
  }

  const name = stringOrUndefined(event.name) ?? "unknown";
  const category = stringOrUndefined(event.cat) ?? "unknown";
  const kind = `${category}:${name}`;
  const args = isRecord(event.args) ? event.args : undefined;
  // Source protection must not depend on timing eligibility or a single
  // selected report location. Track path fields before excluding events.
  collectSourceReferences(args, sourceReferences);

  if (!looksLikeTypeCheckEvent(name, category, event.args)) {
    return null;
  }

  const durationRaw = numberOrUndefined(event.dur) ?? numberOrUndefined(event.duration) ?? 0;
  if (durationRaw <= 0) {
    return null;
  }

  const durationMs = durationRaw / 1000;

  const typeName =
    extractTypeName(args) ??
    extractTypeNameFromTypeIds(name, args, typeMap) ??
    inferTypeFromName(name) ??
    "<anonymous type>";
  const location = extractLocation(args, traceDir, lineMapCache);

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
  const normalizedName = name.toLowerCase();
  const normalizedCat = cat.toLowerCase();

  if (EXCLUDED_CATEGORIES.has(normalizedCat)) {
    return false;
  }

  if (EXCLUDED_EVENT_NAME_PATTERNS.some((pattern) => pattern.test(normalizedName))) {
    return false;
  }

  if (hasTypeMetadata(args)) {
    return true;
  }

  if (INCLUDED_CATEGORIES.has(normalizedCat)) {
    return true;
  }

  return normalizedCat === "check" && CHECK_EVENT_NAME_PATTERNS.some((pattern) => pattern.test(normalizedName));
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

function collectSourceReferences(args: Record<string, unknown> | undefined, references: Set<string>): void {
  if (!args) return;
  // Trace JSON has no cycles. Use an explicit stack to avoid adding recursion
  // risk for deeply nested argument objects and collect every recognized key.
  const pending: unknown[] = [args];
  while (pending.length > 0) {
    const value = pending.pop();
    if (Array.isArray(value)) {
      for (const child of value) pending.push(child);
    } else if (isRecord(value)) {
      for (const [key, child] of Object.entries(value)) {
        if (FILE_KEY_SET.has(key) && typeof child === "string" && child.length > 0) {
          references.add(child);
        } else if (child !== null && typeof child === "object") {
          pending.push(child);
        }
      }
    }
  }
}

function extractLocation(
  args: Record<string, unknown> | undefined,
  traceDir: string,
  lineMapCache: LineMapCache,
): {
  file?: string;
  line?: number;
  character?: number;
} {
  if (!args) {
    return {};
  }

  const resolvedFile = resolveSourceFilePath(findFirstStringByKeys(args, FILE_KEYS), traceDir);
  const explicitLine = findFirstNumberByKeys(args, LINE_KEYS);
  const pos = findFirstNumberByKeys(args, ["pos", "start", "startPos"]);
  const line = explicitLine ?? inferLineFromPos(resolvedFile?.lookupPath, pos, lineMapCache);
  const character = findFirstNumberByKeys(args, CHAR_KEYS);

  return { file: resolvedFile?.displayPath, line, character };
}

function resolveSourceFilePath(
  input: string | undefined,
  traceDir: string,
): { displayPath: string; lookupPath?: string } | undefined {
  if (!input) {
    return undefined;
  }

  const normalizedInput = normalizePathSeparators(input);
  if (isAbsolutePathLike(normalizedInput)) {
    return {
      displayPath: toDisplayPath(normalizedInput),
      lookupPath: normalizedInput,
    };
  }

  return {
    displayPath: normalizedInput,
    lookupPath: findLookupPath(normalizedInput, traceDir),
  };
}

function inferLineFromPos(file: string | undefined, pos: number | undefined, lineMapCache: LineMapCache): number | undefined {
  if (!file || pos === undefined || !Number.isSafeInteger(pos) || pos < 0) {
    return undefined;
  }

  const lineMap = getLineMap(file, lineMapCache);
  if (!lineMap || pos > lineMap.length) {
    return undefined;
  }
  const { starts } = lineMap;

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

// The TypeScript compiler removes a leading BOM when reading a source file;
// trace positions are UTF-16 code-unit offsets in that decoded text, not raw bytes.
function readCompilerSource(file: string): string {
  const bytes = fs.readFileSync(file);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    const body = bytes.subarray(2, bytes.length - bytes.length % 2);
    return body.swap16().toString("utf16le");
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return bytes.toString("utf16le", 2);
  }
  const hasUtf8Bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  return bytes.toString("utf8", hasUtf8Bom ? 3 : 0);
}

function getLineMap(file: string, lineMapCache: LineMapCache): SourceLineMap | undefined {
  if (lineMapCache.has(file)) {
    return lineMapCache.get(file);
  }

  let lineMap: SourceLineMap | undefined;
  try {
    if (fs.statSync(file).isFile()) {
      const text = readCompilerSource(file);
      const starts = [0];
      for (let i = 0; i < text.length; i += 1) {
        const code = text.charCodeAt(i);
        if (code === 13) {
          // CRLF is a single line terminator, as in the TypeScript compiler.
          if (text.charCodeAt(i + 1) === 10) i += 1;
          starts.push(i + 1);
        } else if (code === 10 || code === 0x2028 || code === 0x2029) {
          starts.push(i + 1);
        }
      }
      lineMap = { starts, length: text.length };
    }
  } catch {
    // Source files may not be available on the machine reading the trace.
  }
  lineMapCache.set(file, lineMap);
  return lineMap;
}

function findLookupPath(relativePath: string, traceDir: string): string | undefined {
  const candidates = buildLookupCandidates(relativePath, traceDir);
  return candidates.find(isReadableFile);
}

function buildLookupCandidates(relativePath: string, traceDir: string): string[] {
  const bases = [process.cwd(), ...listTraceAncestorDirs(traceDir), path.resolve(traceDir)];
  const seen = new Set<string>();
  const candidates: string[] = [];

  for (const base of bases) {
    const candidate = path.resolve(base, relativePath);
    if (seen.has(candidate)) {
      continue;
    }
    seen.add(candidate);
    candidates.push(candidate);
  }

  return candidates;
}

function listTraceAncestorDirs(traceDir: string): string[] {
  const result: string[] = [];
  let current = path.dirname(path.resolve(traceDir));

  while (!result.includes(current)) {
    result.push(current);
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  return result;
}

function toDisplayPath(filePath: string): string {
  const normalizedPath = normalizePathSeparators(filePath);
  const relativeToCwd = path.relative(process.cwd(), normalizedPath).replace(/\\/g, "/");
  if (relativeToCwd.length > 0 && !relativeToCwd.startsWith("../") && relativeToCwd !== "..") {
    return relativeToCwd;
  }

  return normalizedPath;
}

function normalizePathSeparators(input: string): string {
  return input.replace(/\\/g, "/");
}

function isAbsolutePathLike(input: string): boolean {
  return path.isAbsolute(input) || /^[A-Za-z]:\//.test(input);
}

function isReadableFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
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

function isTraceLikeFile(filePath: string): boolean {
  return path.basename(filePath).toLowerCase().startsWith("trace");
}

function compareTraceFiles(left: string, right: string): number {
  const leftBase = path.basename(left).toLowerCase();
  const rightBase = path.basename(right).toLowerCase();
  if (leftBase === rightBase) {
    return left.localeCompare(right);
  }
  if (leftBase === "trace.json") {
    return -1;
  }
  if (rightBase === "trace.json") {
    return 1;
  }
  return leftBase.localeCompare(rightBase);
}

function hasTypeMetadata(args: unknown): boolean {
  if (!isRecord(args)) {
    return false;
  }

  const hasTypeName = TYPE_NAME_KEYS.some((key) => {
    const found = findFirstValueByKey(args, key);
    return typeof found === "string" && found.trim().length > 0;
  });
  if (hasTypeName) {
    return true;
  }

  return TYPE_ID_KEYS.some((key) => typeof findFirstValueByKey(args, key) === "number");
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
