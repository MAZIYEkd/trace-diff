export type TraceFormat = 'otlp' | 'chrome' | 'flat';
export type SpanStatus = 'ok' | 'error' | 'unset';
export type DeltaStatus = 'regressed' | 'improved' | 'unchanged' | 'added' | 'removed';
export type CpShift = 'entered' | 'exited' | 'retained' | 'none';

export interface Span {
  id: string;
  parentId: string | null;
  name: string;
  service: string;
  startMs: number;
  durationMs: number;
  endMs: number;
  opKey: string;
  status: SpanStatus;
  attributes: Record<string, unknown>;
  dependsOn: string[];
}

export interface Trace {
  name: string;
  format: TraceFormat;
  spans: Span[];
  metadata: Record<string, unknown>;
  warnings: string[];
}

export interface CriticalPathSegment {
  spanId: string;
  name: string;
  service: string;
  startMs: number;
  endMs: number;
  durationMs: number;
}

export interface CriticalPathResult {
  spanIds: string[];
  spanNames: string[];
  opKeys: string[];
  totalMs: number;
  coveragePct: number;
  longestSpanId: string | null;
  segments: CriticalPathSegment[];
}

export interface IdleGap {
  startMs: number;
  endMs: number;
  durationMs: number;
}

export interface SpanStat {
  key: string;
  name: string;
  service: string;
  count: number;
  totalMs: number;
  selfMs: number;
  meanMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  errorCount: number;
  criticalPathCount: number;
}

export interface TraceAnalysis {
  name: string;
  format: TraceFormat;
  spanCount: number;
  rootSpanId: string | null;
  traceStartMs: number;
  traceEndMs: number;
  wallMs: number;
  sumSelfMs: number;
  sumTotalMs: number;
  parallelismFactor: number;
  errorCount: number;
  errorRatePct: number;
  idleGaps: IdleGap[];
  totalIdleMs: number;
  spanSelfMs: Record<string, number>;
  spanDepth: Record<string, number>;
  spanChildren: Record<string, string[]>;
  criticalPath: CriticalPathResult;
  stats: SpanStat[];
  warnings: string[];
}

export interface SpanDelta {
  key: string;
  name: string;
  service: string;
  status: DeltaStatus;
  baseCount: number;
  candCount: number;
  countDelta: number;
  baseTotalMs: number;
  candTotalMs: number;
  deltaTotalMs: number;
  deltaTotalPct: number | null;
  baseSelfMs: number;
  candSelfMs: number;
  deltaSelfMs: number;
  deltaSelfPct: number | null;
  baseP95Ms: number;
  candP95Ms: number;
  deltaP95Ms: number;
  baseErrors: number;
  candErrors: number;
  inBaseCp: boolean;
  inCandCp: boolean;
  cpShift: CpShift;
}

export interface TraceDiffReport {
  baselineName: string;
  candidateName: string;
  baselineAnalysis: TraceAnalysis;
  candidateAnalysis: TraceAnalysis;
  wallDeltaMs: number;
  wallDeltaPct: number | null;
  selfSumDeltaMs: number;
  parallelismDelta: number;
  spanCountDelta: number;
  errorDelta: number;
  addedOps: string[];
  removedOps: string[];
  enteredCp: string[];
  exitedCp: string[];
  retainedCp: string[];
  deltas: SpanDelta[];
  hasRegression: boolean;
  regressionPctThreshold: number | null;
}
