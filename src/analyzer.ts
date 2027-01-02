import type { AnalyzeOptions, AnalysisResult, SlowTypeRecord, Suggestion } from "./types.js";
import type { ParsedTypeTiming } from "./parser.js";

export function analyzeSlowTypes(
  entries: ParsedTypeTiming[],
  options: AnalyzeOptions,
): AnalysisResult {
  const grouped = new Map<string, SlowTypeRecord>();
  const peakEntryDurationByType = new Map<string, number>();

  for (const entry of entries) {
    // An anonymous label is not a type identity. Keep unrelated source
    // locations separate, including the unlocated bucket. Named types retain
    // their existing cross-location aggregation.
    const key = entry.typeName === "<anonymous type>" || entry.typeName === "{}"
      ? JSON.stringify([entry.typeName, entry.file ?? null,
          entry.file ? entry.line ?? null : null,
          entry.file ? entry.character ?? null : null])
      : JSON.stringify([entry.typeName]);
    const current = grouped.get(key);
    if (!current) {
      grouped.set(key, {
        typeName: entry.typeName,
        durationMs: entry.durationMs,
        location: {
          file: entry.file,
          line: entry.line,
          character: entry.character,
        },
        occurrences: 1,
        rawKinds: [entry.kind],
      });
      peakEntryDurationByType.set(key, entry.durationMs);
      continue;
    }

    current.durationMs += entry.durationMs;
    current.occurrences += 1;
    const peakEntryDuration = peakEntryDurationByType.get(key) ?? 0;
    if (entry.durationMs > peakEntryDuration) {
      current.location = {
        file: entry.file,
        line: entry.line,
        character: entry.character,
      };
      peakEntryDurationByType.set(key, entry.durationMs);
    }
    if (!current.rawKinds.includes(entry.kind)) {
      current.rawKinds.push(entry.kind);
    }
  }

  const sorted = [...grouped.values()]
    .filter((record) => record.durationMs >= options.minMs)
    .sort((a, b) => b.durationMs - a.durationMs);
  const top = sorted.slice(0, Math.max(1, options.top));
  const suggestions = createSuggestions(top, Math.min(8, options.top));
  const totalDurationMs = sorted.reduce((sum, item) => sum + item.durationMs, 0);

  return {
    top,
    suggestions,
    totalDurationMs,
  };
}

function createSuggestions(items: SlowTypeRecord[], maxCount: number): Suggestion[] {
  const suggestions: Suggestion[] = [];
  const seen = new Set<string>();

  for (const item of items) {
    const name = item.typeName;
    const normalized = name.toLowerCase();

    if (seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);

    if (normalized.includes("anonymous") || normalized === "{}") {
      suggestions.push({
        typeName: name,
        reason: "事件缺少可区分的类型名",
        advice: "结合 --format json 查看已知热点位置与 kind；未知位置不应归因到某个源码文件",
      });
      if (suggestions.length >= maxCount) {
        break;
      }
      continue;
    }

    if (/deep|recursive|nested/.test(normalized)) {
      suggestions.push({
        typeName: name,
        reason: "可能包含递归或深层展开",
        advice: "考虑加深度上限（bounded depth）或拆分为多层类型别名",
      });
      if (suggestions.length >= maxCount) {
        break;
      }
      continue;
    }

    if (name.includes("&") || normalized.includes("intersection")) {
      suggestions.push({
        typeName: name,
        reason: "交叉类型可能导致关系比较开销增加",
        advice: "尝试拆分交叉类型并缓存中间类型别名",
      });
      if (suggestions.length >= maxCount) {
        break;
      }
      continue;
    }

    if (name.includes("|") || normalized.includes("union")) {
      suggestions.push({
        typeName: name,
        reason: "大型联合类型会增加分配与比较次数",
        advice: "缩小联合成员数量，或将常用分支提取为独立类型",
      });
      if (suggestions.length >= maxCount) {
        break;
      }
      continue;
    }

    if (name.includes("<") && name.includes(">")) {
      suggestions.push({
        typeName: name,
        reason: "泛型实例化次数可能较高",
        advice: "减少嵌套泛型层级，避免在热点路径重复实例化",
      });
      if (suggestions.length >= maxCount) {
        break;
      }
      continue;
    }

    suggestions.push({
      typeName: name,
      reason: "该类型在 trace 中累计耗时较高",
      advice: "检查引用链，拆分复杂条件类型，并评估是否可用显式接口替代",
    });

    if (suggestions.length >= maxCount) {
      break;
    }
  }

  return suggestions;
}
