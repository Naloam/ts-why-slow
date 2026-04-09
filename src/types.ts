export interface SourceLocation {
  file?: string;
  line?: number;
  character?: number;
}

export interface SlowTypeRecord {
  typeName: string;
  durationMs: number;
  location?: SourceLocation;
  occurrences: number;
  rawKinds: string[];
}

export interface Suggestion {
  typeName: string;
  reason: string;
  advice: string;
}

export interface AnalysisResult {
  top: SlowTypeRecord[];
  suggestions: Suggestion[];
  totalDurationMs: number;
}

export interface AnalyzeOptions {
  top: number;
  minMs: number;
}
