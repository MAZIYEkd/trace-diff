import type {
  CpShift,
  CriticalPathResult,
  CriticalPathSegment,
  DeltaStatus,
  IdleGap,
  Span,
  SpanDelta,
  SpanStat,
  SpanStatus,
  Trace,
  TraceAnalysis,
  TraceDiffReport,
  TraceFormat,
} from './types';

const EPS = 1e-9;
const DIFF_EPS = 1e-6;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function round(val: number, digits = 6): number {
  const factor = Math.pow(10, digits);
  return Math.round(val * factor) / factor;
}

function decodeOtlpValue(value: unknown): unknown {
  if (!isRecord(value)) return value;
  if ('stringValue' in value) return value.stringValue;
  if ('intValue' in value) {
    const parsed = Number(value.intValue);
    return Number.isFinite(parsed) ? parsed : value.intValue;
  }
  if ('doubleValue' in value) {
    const parsed = Number(value.doubleValue);
    return Number.isFinite(parsed) ? parsed : value.doubleValue;
  }
  if ('boolValue' in value) return Boolean(value.boolValue);
  if ('arrayValue' in value && isRecord(value.arrayValue)) {
    const items = Array.isArray(value.arrayValue.values) ? value.arrayValue.values : [];
    return items.map(decodeOtlpValue);
  }
  if ('kvlistValue' in value && isRecord(value.kvlistValue)) {
    return decodeOtlpAttributes(value.kvlistValue.values);
  }
  return value;
}

function decodeOtlpAttributes(attrs: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!Array.isArray(attrs)) return out;
  for (const entry of attrs) {
    if (isRecord(entry) && 'key' in entry) {
      out[String(entry.key)] = decodeOtlpValue(entry.value);
    }
  }
  return out;
}

function normalizeStatus(raw: unknown): SpanStatus {
  if (raw == null) return 'unset';
  if (isRecord(raw)) {
    const code = raw.code;
    if (code === 2 || code === 'STATUS_CODE_ERROR' || code === 'ERROR' || code === 'error') {
      return 'error';
    }
    if (code === 1 || code === 'STATUS_CODE_OK' || code === 'OK' || code === 'ok') {
      return 'ok';
    }
    return 'unset';
  }
  const text = String(raw).trim().toLowerCase();
  if (['error', 'err', 'failed', 'fail', '2', 'status_code_error'].includes(text)) return 'error';
  if (['ok', 'success', '1', 'status_code_ok'].includes(text)) return 'ok';
  return 'unset';
}

function parseDependsOn(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((x) => x != null && String(x) !== '').map(String);
  }
  if (typeof raw === 'string' && raw.trim()) {
    return raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function makeSpan(params: {
  id: string;
  parentId: string | null;
  name: string;
  service: string;
  startMs: number;
  durationMs: number;
  status: SpanStatus;
  attributes: Record<string, unknown>;
  dependsOn?: string[];
}): Span {
  return {
    id: params.id,
    parentId: params.parentId,
    name: params.name,
    service: params.service,
    startMs: params.startMs,
    durationMs: params.durationMs,
    endMs: params.startMs + params.durationMs,
    opKey: `${params.service}::${params.name}`,
    status: params.status,
    attributes: params.attributes,
    dependsOn: params.dependsOn ?? [],
  };
}

function parseBigIntNs(raw: unknown, fallback: bigint): bigint {
  if (typeof raw === 'bigint') return raw;
  if (typeof raw === 'string' && /^-?\d+$/.test(raw.trim())) {
    return BigInt(raw.trim());
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return BigInt(Math.trunc(raw));
  }
  if (raw == null) return fallback;
  throw new Error(`Invalid nanosecond timestamp: ${String(raw)}`);
}

export function detectFormat(data: unknown): TraceFormat {
  if (isRecord(data)) {
    if ('resourceSpans' in data) return 'otlp';
    if ('traceEvents' in data) return 'chrome';
    if ('spans' in data && Array.isArray(data.spans)) return 'flat';
  }
  if (Array.isArray(data)) {
    if (data.length === 0) return 'flat';
    const sample = data.find(isRecord);
    if (!sample) throw new Error('Trace JSON array must contain objects.');
    if ('ph' in sample && 'ts' in sample) return 'chrome';
    if ('startMs' in sample || 'start_ms' in sample || 'durationMs' in sample || 'duration_ms' in sample) {
      return 'flat';
    }
    if ('name' in sample && ('id' in sample || 'spanId' in sample)) return 'flat';
  }
  throw new Error(
    "Unrecognized trace format. Expected OpenTelemetry OTLP JSON ('resourceSpans'), Chrome Trace Event JSON ('traceEvents'), or a flat span JSON array."
  );
}

function normalizeRelativeStart(spans: Span[]): number | null {
  if (spans.length === 0) return null;
  let minStart = Infinity;
  for (const s of spans) {
    if (s.startMs < minStart) minStart = s.startMs;
  }
  if (minStart !== 0) {
    for (const s of spans) {
      s.startMs -= minStart;
      s.endMs = s.startMs + s.durationMs;
    }
  }
  return minStart;
}

function parseOtlp(data: Record<string, unknown>, name: string): Trace {
  const resourceSpans = data.resourceSpans;
  if (!Array.isArray(resourceSpans)) throw new Error("OTLP 'resourceSpans' must be a list.");

  const warnings: string[] = [];
  const entries: Array<{
    id: string;
    parentId: string | null;
    name: string;
    service: string;
    startNs: bigint;
    endNs: bigint;
    status: SpanStatus;
    attributes: Record<string, unknown>;
    dependsOn: string[];
  }> = [];

  for (const rs of resourceSpans) {
    if (!isRecord(rs)) continue;
    const resource = isRecord(rs.resource) ? rs.resource : {};
    const resAttrs = decodeOtlpAttributes(resource.attributes);
    const serviceName = String(resAttrs['service.name'] || 'unknown-service');
    const scopes = Array.isArray(rs.scopeSpans)
      ? rs.scopeSpans
      : Array.isArray(rs.instrumentationLibrarySpans)
      ? rs.instrumentationLibrarySpans
      : [];

    for (const ss of scopes) {
      if (!isRecord(ss)) continue;
      const scopeInfo = isRecord(ss.scope) ? ss.scope : {};
      const scopeName = scopeInfo.name ? String(scopeInfo.name) : undefined;
      const rawSpans = Array.isArray(ss.spans) ? ss.spans : [];

      for (const raw of rawSpans) {
        if (!isRecord(raw)) continue;
        const spanId = String(raw.spanId || raw.id || `span-${entries.length}`);
        const parentRaw = raw.parentSpanId ?? raw.parentId;
        const parentId = parentRaw != null && parentRaw !== '' ? String(parentRaw) : null;
        const spanName = String(raw.name || 'unnamed');
        const attrs = decodeOtlpAttributes(raw.attributes);
        if (scopeName && !('otel.scope.name' in attrs)) {
          attrs['otel.scope.name'] = scopeName;
        }
        const svc = 'service.name' in attrs ? String(attrs['service.name']) : serviceName;

        let startNs: bigint;
        let endNs: bigint;
        try {
          startNs = parseBigIntNs(raw.startTimeUnixNano, 0n);
          endNs = parseBigIntNs(raw.endTimeUnixNano, startNs);
        } catch (err) {
          warnings.push(`Span '${spanName}' (${spanId}) has invalid timestamps: ${String(err)}`);
          continue;
        }
        if (endNs < startNs) {
          warnings.push(
            `Clock skew detected on span '${spanName}' (${spanId}): endTimeUnixNano < startTimeUnixNano; clamped duration to 0 ms.`
          );
          endNs = startNs;
        }
        entries.push({
          id: spanId,
          parentId,
          name: spanName,
          service: svc,
          startNs,
          endNs,
          status: normalizeStatus(raw.status),
          attributes: attrs,
          dependsOn: parseDependsOn(attrs['trace_diff.depends_on']),
        });
      }
    }
  }

  let originNs: bigint | null = null;
  for (const e of entries) {
    if (originNs === null || e.startNs < originNs) originNs = e.startNs;
  }
  const baseNs = originNs ?? 0n;
  const spans = entries.map((e) =>
    makeSpan({
      id: e.id,
      parentId: e.parentId,
      name: e.name,
      service: e.service,
      startMs: Number(e.startNs - baseNs) / 1_000_000,
      durationMs: Number(e.endNs - e.startNs) / 1_000_000,
      status: e.status,
      attributes: e.attributes,
      dependsOn: e.dependsOn,
    })
  );

  const metadata: Record<string, unknown> = isRecord(data.metadata) ? { ...data.metadata } : {};
  if (originNs !== null) {
    metadata.origin_ns = originNs.toString();
    metadata.origin_ms = Number(originNs) / 1_000_000;
  }
  return { name, format: 'otlp', spans, metadata, warnings };
}

function inferChromeParents(spans: Span[], threadKeys: Map<string, string>): void {
  const byThread = new Map<string, Span[]>();
  for (const span of spans) {
    const tk = threadKeys.get(span.id) ?? '0:0';
    const list = byThread.get(tk) ?? [];
    list.push(span);
    byThread.set(tk, list);
  }
  for (const group of byThread.values()) {
    group.sort((a, b) => a.startMs - b.startMs || b.durationMs - a.durationMs || a.id.localeCompare(b.id));
    const stack: Span[] = [];
    for (const span of group) {
      while (stack.length > 0 && stack[stack.length - 1].endMs + EPS < span.startMs) {
        stack.pop();
      }
      if (span.parentId === null && stack.length > 0) {
        for (let i = stack.length - 1; i >= 0; i--) {
          const cand = stack[i];
          if (cand.startMs <= span.startMs + EPS && span.endMs <= cand.endMs + EPS) {
            span.parentId = cand.id;
            break;
          }
        }
      }
      stack.push(span);
    }
  }
}

function parseChrome(data: unknown, name: string): Trace {
  const events = isRecord(data) ? data.traceEvents : data;
  if (!Array.isArray(events)) throw new Error("Chrome 'traceEvents' must be a list.");

  const warnings: string[] = [];
  const processNames = new Map<string, string>();
  const threadNames = new Map<string, string>();

  for (const ev of events) {
    if (!isRecord(ev) || ev.ph !== 'M') continue;
    const pid = String(ev.pid ?? 0);
    const tid = String(ev.tid ?? 0);
    const args = isRecord(ev.args) ? ev.args : {};
    if (ev.name === 'process_name' && args.name) {
      processNames.set(pid, String(args.name));
    } else if (ev.name === 'thread_name' && args.name) {
      threadNames.set(`${pid}:${tid}`, String(args.name));
    }
  }

  const serviceLabel = (pid: string, tid: string, args: Record<string, unknown>): string => {
    if (args.service) return String(args.service);
    const pname = processNames.get(pid);
    const tname = threadNames.get(`${pid}:${tid}`);
    if (pname && tname) return `${pname}/${tname}`;
    if (pname) return pname;
    if (tname) return tname;
    return `pid:${pid}/tid:${tid}`;
  };

  interface OpenFrame {
    id: string;
    name: string;
    tsUs: number;
    args: Record<string, unknown>;
    cat?: unknown;
    pid: string;
    tid: string;
  }

  const spans: Span[] = [];
  const threadKeys = new Map<string, string>();
  const openStacks = new Map<string, OpenFrame[]>();
  let maxTsUs = 0;
  let counter = 0;

  for (const ev of events) {
    if (!isRecord(ev)) continue;
    const ph = ev.ph;
    if (ph !== 'X' && ph !== 'B' && ph !== 'E') continue;
    if (ev.ts == null) continue;
    const tsUs = Number(ev.ts);
    if (!Number.isFinite(tsUs)) {
      warnings.push(`Skipping Chrome event '${String(ev.name)}' with invalid timestamp.`);
      continue;
    }
    if (tsUs > maxTsUs) maxTsUs = tsUs;

    const pid = String(ev.pid ?? 0);
    const tid = String(ev.tid ?? 0);
    const tk = `${pid}:${tid}`;
    const args = isRecord(ev.args) ? { ...ev.args } : {};

    if (ph === 'X') {
      let durUs = Number(ev.dur ?? 0);
      if (!Number.isFinite(durUs)) durUs = 0;
      if (durUs < 0) {
        warnings.push(`Clock skew detected on Chrome event '${String(ev.name)}': negative duration clamped to 0 ms.`);
        durUs = 0;
      }
      if (tsUs + durUs > maxTsUs) maxTsUs = tsUs + durUs;
      counter += 1;
      const spanId = String(args.id ?? ev.id ?? `chrome-${counter}`);
      const parentRaw = args.parentId ?? args.parent_id;
      const parentId = parentRaw != null && parentRaw !== '' ? String(parentRaw) : null;
      const status = normalizeStatus(args.status ?? (args.error ? 'error' : 'ok'));
      if (ev.cat && !('category' in args)) args.category = String(ev.cat);
      args.pid = ev.pid ?? 0;
      args.tid = ev.tid ?? 0;

      const span = makeSpan({
        id: spanId,
        parentId,
        name: String(ev.name || 'unnamed'),
        service: serviceLabel(pid, tid, args),
        startMs: tsUs / 1000,
        durationMs: durUs / 1000,
        status,
        attributes: args,
        dependsOn: parseDependsOn(args.dependsOn ?? args.depends_on),
      });
      spans.push(span);
      threadKeys.set(span.id, tk);
    } else if (ph === 'B') {
      counter += 1;
      const spanId = String(args.id ?? ev.id ?? `chrome-${counter}`);
      const stack = openStacks.get(tk) ?? [];
      stack.push({ id: spanId, name: String(ev.name || 'unnamed'), tsUs, args, cat: ev.cat, pid, tid });
      openStacks.set(tk, stack);
    } else if (ph === 'E') {
      const stack = openStacks.get(tk);
      if (!stack || stack.length === 0) {
        warnings.push(`Unmatched Chrome 'E' event '${String(ev.name)}' on pid=${pid}, tid=${tid}; ignored.`);
        continue;
      }
      const begin = stack.pop()!;
      const mergedArgs: Record<string, unknown> = { ...begin.args, ...args };
      let durUs = tsUs - begin.tsUs;
      if (durUs < 0) {
        warnings.push(`Clock skew detected on paired B/E span '${begin.name}': end < begin; clamped to 0 ms.`);
        durUs = 0;
      }
      const parentRaw = mergedArgs.parentId ?? mergedArgs.parent_id;
      const parentId =
        parentRaw != null && parentRaw !== ''
          ? String(parentRaw)
          : stack.length > 0
          ? stack[stack.length - 1].id
          : null;
      const status = normalizeStatus(mergedArgs.status ?? (mergedArgs.error ? 'error' : 'ok'));
      if (begin.cat && !('category' in mergedArgs)) mergedArgs.category = String(begin.cat);
      mergedArgs.pid = ev.pid ?? 0;
      mergedArgs.tid = ev.tid ?? 0;

      const span = makeSpan({
        id: begin.id,
        parentId,
        name: begin.name,
        service: serviceLabel(begin.pid, begin.tid, mergedArgs),
        startMs: begin.tsUs / 1000,
        durationMs: durUs / 1000,
        status,
        attributes: mergedArgs,
        dependsOn: parseDependsOn(mergedArgs.dependsOn ?? mergedArgs.depends_on),
      });
      spans.push(span);
      threadKeys.set(span.id, tk);
    }
  }

  for (const [tk, stack] of openStacks.entries()) {
    while (stack.length > 0) {
      const begin = stack.pop()!;
      const durUs = Math.max(0, maxTsUs - begin.tsUs);
      warnings.push(`Unclosed Chrome 'B' event '${begin.name}' on ${tk}; closed at trace end.`);
      const parentId = stack.length > 0 ? stack[stack.length - 1].id : null;
      const span = makeSpan({
        id: begin.id,
        parentId,
        name: begin.name,
        service: serviceLabel(begin.pid, begin.tid, begin.args),
        startMs: begin.tsUs / 1000,
        durationMs: durUs / 1000,
        status: normalizeStatus(begin.args.status ?? 'ok'),
        attributes: begin.args,
      });
      spans.push(span);
      threadKeys.set(span.id, tk);
    }
  }

  inferChromeParents(spans, threadKeys);
  const originMs = normalizeRelativeStart(spans);
  const metadata: Record<string, unknown> = isRecord(data) && isRecord(data.metadata) ? { ...data.metadata } : {};
  if (originMs !== null) metadata.origin_ms = originMs;
  return { name, format: 'chrome', spans, metadata, warnings };
}

function parseFlat(data: unknown, name: string): Trace {
  const isWrapper = isRecord(data);
  const rawSpans = isWrapper ? data.spans : data;
  if (!Array.isArray(rawSpans)) throw new Error('Flat trace spans must be a JSON array.');

  const metadata: Record<string, unknown> = isWrapper && isRecord(data.metadata) ? { ...data.metadata } : {};
  const traceName = isWrapper && data.name ? String(data.name) : name;
  const warnings: string[] = [];
  const spans: Span[] = [];

  rawSpans.forEach((raw, idx) => {
    if (!isRecord(raw)) {
      warnings.push(`Skipping non-object span at index ${idx}.`);
      return;
    }
    const id = String(raw.id ?? raw.spanId ?? `span-${idx}`);
    const parentRaw = 'parentId' in raw ? raw.parentId : raw.parent_id;
    const parentId = parentRaw != null && parentRaw !== '' ? String(parentRaw) : null;
    const spanName = String(raw.name ?? 'unnamed');
    const service = String(raw.service ?? 'default');
    const startMs = Number('startMs' in raw ? raw.startMs : raw.start_ms ?? 0);
    let durationMs = Number('durationMs' in raw ? raw.durationMs : raw.duration_ms ?? 0);
    if (!Number.isFinite(startMs) || !Number.isFinite(durationMs)) {
      warnings.push(`Span '${spanName}' (${id}) has invalid timing.`);
      return;
    }
    if (durationMs < 0) {
      warnings.push(`Clock skew detected on span '${spanName}' (${id}): negative duration clamped to 0 ms.`);
      durationMs = 0;
    }
    const attrs = isRecord(raw.attributes) ? { ...raw.attributes } : {};
    const dependsOn = parseDependsOn('dependsOn' in raw ? raw.dependsOn : raw.depends_on);
    spans.push(
      makeSpan({
        id,
        parentId,
        name: spanName,
        service,
        startMs,
        durationMs,
        status: normalizeStatus(raw.status ?? 'ok'),
        attributes: attrs,
        dependsOn,
      })
    );
  });

  const originMs = normalizeRelativeStart(spans);
  if (originMs !== null && !('origin_ms' in metadata)) metadata.origin_ms = originMs;
  return { name: traceName, format: 'flat', spans, metadata, warnings };
}

export function parseTrace(data: unknown, name = 'trace'): Trace {
  const fmt = detectFormat(data);
  if (fmt === 'otlp') return parseOtlp(data as Record<string, unknown>, name);
  if (fmt === 'chrome') return parseChrome(data, name);
  return parseFlat(data, name);
}

function mergeIntervals(intervals: Array<[number, number]>): Array<[number, number]> {
  const valid = intervals.filter(([s, e]) => e > s + EPS);
  if (valid.length === 0) return [];
  valid.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [[valid[0][0], valid[0][1]]];
  for (let i = 1; i < valid.length; i++) {
    const [start, end] = valid[i];
    const last = merged[merged.length - 1];
    if (start <= last[1] + EPS) {
      if (end > last[1]) last[1] = end;
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}

function percentile(sorted: number[], pct: number): number {
  const n = sorted.length;
  if (n === 0) return 0;
  if (n === 1) return sorted[0];
  const rank = (pct / 100) * (n - 1);
  const low = Math.floor(rank);
  const high = Math.min(low + 1, n - 1);
  return sorted[low] + (rank - low) * (sorted[high] - sorted[low]);
}

function computeCriticalPath(
  spansById: Map<string, Span>,
  children: Map<string, string[]>,
  wallMs: number,
  traceStartMs: number,
  traceEndMs: number
): CriticalPathResult {
  if (spansById.size === 0) {
    return {
      spanIds: [],
      spanNames: [],
      opKeys: [],
      totalMs: 0,
      coveragePct: 0,
      longestSpanId: null,
      segments: [],
    };
  }

  let terminal: Span | null = null;
  for (const s of spansById.values()) {
    if (!terminal) {
      terminal = s;
      continue;
    }
    const endDiff = round(s.endMs, 9) - round(terminal.endMs, 9);
    const sIsRoot = s.parentId === null || !spansById.has(s.parentId) ? 1 : 0;
    const tIsRoot = terminal.parentId === null || !spansById.has(terminal.parentId) ? 1 : 0;
    if (
      endDiff > 0 ||
      (endDiff === 0 && sIsRoot > tIsRoot) ||
      (endDiff === 0 && sIsRoot === tIsRoot && s.durationMs > terminal.durationMs)
    ) {
      terminal = s;
    }
  }

  const segments: CriticalPathSegment[] = [];
  const visiting = new Set<string>();

  const emitSegment = (span: Span, start: number, end: number) => {
    if (end > start + EPS) {
      segments.push({
        spanId: span.id,
        name: span.name,
        service: span.service,
        startMs: start,
        endMs: end,
        durationMs: end - start,
      });
    }
  };

  const walkSpan = (span: Span, winStart: number, winEnd: number) => {
    if (winEnd <= winStart + EPS) return;
    if (visiting.has(span.id)) {
      emitSegment(span, winStart, winEnd);
      return;
    }
    visiting.add(span.id);
    try {
      let curEnd = winEnd;
      const childSpans = (children.get(span.id) ?? [])
        .map((cid) => spansById.get(cid))
        .filter((s): s is Span => Boolean(s) && !visiting.has(s!.id));

      while (curEnd > winStart + EPS) {
        let bestChild: Span | null = null;
        let bestEnd = winStart;
        for (const child of childSpans) {
          const clippedEnd = Math.min(child.endMs, curEnd);
          const clippedStart = Math.max(child.startMs, winStart);
          if (clippedEnd <= clippedStart + EPS) continue;
          if (
            clippedEnd > bestEnd + EPS ||
            (bestChild && Math.abs(clippedEnd - bestEnd) <= EPS && child.durationMs > bestChild.durationMs)
          ) {
            bestEnd = clippedEnd;
            bestChild = child;
          }
        }
        if (!bestChild) {
          emitSegment(span, winStart, curEnd);
          break;
        }
        if (curEnd > bestEnd + EPS) {
          emitSegment(span, bestEnd, curEnd);
        }
        const childStart = Math.max(bestChild.startMs, winStart);
        walkSpan(bestChild, childStart, bestEnd);

        if (childStart > winStart + EPS && bestChild.dependsOn.length > 0) {
          let bestDep: Span | null = null;
          for (const depId of bestChild.dependsOn) {
            const dep = spansById.get(depId);
            if (!dep || visiting.has(dep.id)) continue;
            if (dep.endMs <= childStart + EPS && dep.endMs > winStart + EPS) {
              if (!bestDep || dep.endMs > bestDep.endMs + EPS) bestDep = dep;
            }
          }
          if (bestDep) {
            const depEnd = Math.min(bestDep.endMs, childStart);
            const depStart = Math.max(bestDep.startMs, winStart);
            if (depEnd > depStart + EPS) {
              walkSpan(bestDep, depStart, depEnd);
              curEnd = depStart;
              continue;
            }
          }
        }
        curEnd = childStart;
      }
    } finally {
      visiting.delete(span.id);
    }
  };

  if (terminal) {
    walkSpan(terminal, terminal.startMs, terminal.endMs);
  }

  let safety = 0;
  while (safety < spansById.size + 5 && segments.length > 0) {
    safety += 1;
    let earliestSeg = segments[0];
    for (const seg of segments) {
      if (seg.startMs < earliestSeg.startMs) earliestSeg = seg;
    }
    const earliest = earliestSeg.startMs;
    if (earliest <= traceStartMs + EPS) break;
    const anchor = spansById.get(earliestSeg.spanId);
    if (!anchor) break;

    let prevSpan: Span | null = null;
    for (const depId of anchor.dependsOn) {
      const dep = spansById.get(depId);
      if (dep && dep.startMs < earliest - EPS && dep.endMs <= earliest + EPS) {
        if (!prevSpan || dep.endMs > prevSpan.endMs + EPS) prevSpan = dep;
      }
    }
    if (!prevSpan && anchor.parentId && spansById.has(anchor.parentId)) {
      const parent = spansById.get(anchor.parentId)!;
      if (parent.startMs < earliest - EPS) prevSpan = parent;
    }
    if (!prevSpan) {
      for (const s of spansById.values()) {
        if (s.startMs < earliest - EPS && s.endMs >= earliest - EPS) {
          if (
            !prevSpan ||
            s.startMs > prevSpan.startMs ||
            (s.startMs === prevSpan.startMs && s.durationMs > prevSpan.durationMs)
          ) {
            prevSpan = s;
          }
        }
      }
    }
    if (!prevSpan) break;
    const winEnd = Math.min(prevSpan.endMs, earliest);
    if (winEnd <= prevSpan.startMs + EPS) break;
    walkSpan(prevSpan, prevSpan.startMs, winEnd);
  }

  segments.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const coalesced: CriticalPathSegment[] = [];
  for (const seg of segments) {
    const prev = coalesced[coalesced.length - 1];
    if (prev && prev.spanId === seg.spanId && seg.startMs <= prev.endMs + EPS) {
      const newEnd = Math.max(prev.endMs, seg.endMs);
      coalesced[coalesced.length - 1] = {
        ...prev,
        endMs: newEnd,
        durationMs: newEnd - prev.startMs,
      };
    } else {
      coalesced.push(seg);
    }
  }

  const contrib = new Map<string, number>();
  const spanIds: string[] = [];
  const spanNames: string[] = [];
  const opKeys: string[] = [];
  const seen = new Set<string>();
  let totalMs = 0;

  for (const seg of coalesced) {
    totalMs += seg.durationMs;
    contrib.set(seg.spanId, (contrib.get(seg.spanId) ?? 0) + seg.durationMs);
    if (!seen.has(seg.spanId)) {
      seen.add(seg.spanId);
      spanIds.push(seg.spanId);
      spanNames.push(seg.name);
      opKeys.push(`${seg.service}::${seg.name}`);
    }
  }

  let longestSpanId: string | null = null;
  let longestVal = -1;
  for (const [sid, val] of contrib.entries()) {
    if (val > longestVal) {
      longestVal = val;
      longestSpanId = sid;
    }
  }

  const effectiveWall = wallMs > EPS ? wallMs : Math.max(0, traceEndMs - traceStartMs);
  const coveragePct = effectiveWall > EPS ? (totalMs / effectiveWall) * 100 : coalesced.length > 0 ? 100 : 0;

  return {
    spanIds,
    spanNames,
    opKeys,
    totalMs: round(totalMs, 6),
    coveragePct: round(Math.min(coveragePct, 100), 4),
    longestSpanId,
    segments: coalesced,
  };
}

export function analyzeTrace(trace: Trace): TraceAnalysis {
  if (trace.spans.length === 0) {
    return {
      name: trace.name,
      format: trace.format,
      spanCount: 0,
      rootSpanId: null,
      traceStartMs: 0,
      traceEndMs: 0,
      wallMs: 0,
      sumSelfMs: 0,
      sumTotalMs: 0,
      parallelismFactor: 0,
      errorCount: 0,
      errorRatePct: 0,
      idleGaps: [],
      totalIdleMs: 0,
      spanSelfMs: {},
      spanDepth: {},
      spanChildren: {},
      criticalPath: {
        spanIds: [],
        spanNames: [],
        opKeys: [],
        totalMs: 0,
        coveragePct: 0,
        longestSpanId: null,
        segments: [],
      },
      stats: [],
      warnings: [...trace.warnings],
    };
  }

  const warnings = [...trace.warnings];
  const spansById = new Map<string, Span>();
  for (const span of trace.spans) {
    if (spansById.has(span.id)) {
      warnings.push(`Duplicate span id '${span.id}' encountered; keeping latest definition.`);
    }
    spansById.set(span.id, span);
  }

  const children = new Map<string, string[]>();
  const roots: string[] = [];
  for (const span of spansById.values()) {
    if (span.parentId && spansById.has(span.parentId) && span.parentId !== span.id) {
      const list = children.get(span.parentId) ?? [];
      list.push(span.id);
      children.set(span.parentId, list);
    } else {
      roots.push(span.id);
    }
  }

  const sortIds = (ids: string[]) =>
    ids.sort((a, b) => {
      const sa = spansById.get(a)!;
      const sb = spansById.get(b)!;
      return sa.startMs - sb.startMs || sb.durationMs - sa.durationMs || a.localeCompare(b);
    });
  for (const list of children.values()) sortIds(list);
  sortIds(roots);

  let traceStartMs = Infinity;
  let traceEndMs = -Infinity;
  for (const s of spansById.values()) {
    if (s.startMs < traceStartMs) traceStartMs = s.startMs;
    if (s.endMs > traceEndMs) traceEndMs = s.endMs;
  }
  const wallMs = Math.max(0, traceEndMs - traceStartMs);

  const spanSelfMs: Record<string, number> = {};
  for (const span of spansById.values()) {
    const clipped: Array<[number, number]> = [];
    for (const cid of children.get(span.id) ?? []) {
      const child = spansById.get(cid)!;
      const cs = Math.max(child.startMs, span.startMs);
      const ce = Math.min(child.endMs, span.endMs);
      if (ce > cs + EPS) clipped.push([cs, ce]);
    }
    const merged = mergeIntervals(clipped);
    const covered = merged.reduce((acc, [s, e]) => acc + (e - s), 0);
    spanSelfMs[span.id] = round(Math.max(0, span.durationMs - covered), 6);
  }

  const allMerged = mergeIntervals([...spansById.values()].map((s) => [s.startMs, s.endMs]));
  const idleGaps: IdleGap[] = [];
  for (let i = 0; i < allMerged.length - 1; i++) {
    const gs = allMerged[i][1];
    const ge = allMerged[i + 1][0];
    if (ge > gs + EPS) {
      idleGaps.push({ startMs: round(gs, 6), endMs: round(ge, 6), durationMs: round(ge - gs, 6) });
    }
  }
  const totalIdleMs = round(
    idleGaps.reduce((acc, g) => acc + g.durationMs, 0),
    6
  );

  const spanDepth: Record<string, number> = {};
  const queue: Array<[string, number]> = roots.map((r) => [r, 0]);
  while (queue.length > 0) {
    const [sid, d] = queue.shift()!;
    if (sid in spanDepth) continue;
    spanDepth[sid] = d;
    for (const cid of children.get(sid) ?? []) {
      if (!(cid in spanDepth)) queue.push([cid, d + 1]);
    }
  }
  for (const sid of spansById.keys()) {
    if (!(sid in spanDepth)) spanDepth[sid] = 0;
  }

  const criticalPath = computeCriticalPath(spansById, children, wallMs, traceStartMs, traceEndMs);
  const cpSet = new Set(criticalPath.spanIds);

  const sumSelfMs = round(
    Object.values(spanSelfMs).reduce((acc, v) => acc + v, 0),
    6
  );
  const sumTotalMs = round(
    [...spansById.values()].reduce((acc, s) => acc + s.durationMs, 0),
    6
  );
  const parallelismFactor = wallMs > EPS ? round(sumSelfMs / wallMs, 4) : 0;
  const errorCount = [...spansById.values()].filter((s) => s.status === 'error').length;
  const errorRatePct = round((errorCount / spansById.size) * 100, 2);

  const grouped = new Map<string, Span[]>();
  for (const span of spansById.values()) {
    const list = grouped.get(span.opKey) ?? [];
    list.push(span);
    grouped.set(span.opKey, list);
  }

  const stats: SpanStat[] = [];
  for (const [key, group] of grouped.entries()) {
    const durations = group.map((s) => s.durationMs).sort((a, b) => a - b);
    const total = durations.reduce((a, b) => a + b, 0);
    const selfTotal = group.reduce((a, s) => a + spanSelfMs[s.id], 0);
    const count = group.length;
    stats.push({
      key,
      name: group[0].name,
      service: group[0].service,
      count,
      totalMs: round(total, 6),
      selfMs: round(selfTotal, 6),
      meanMs: round(total / count, 6),
      p50Ms: round(percentile(durations, 50), 6),
      p95Ms: round(percentile(durations, 95), 6),
      maxMs: round(durations[durations.length - 1], 6),
      errorCount: group.filter((s) => s.status === 'error').length,
      criticalPathCount: group.filter((s) => cpSet.has(s.id)).length,
    });
  }
  stats.sort((a, b) => b.selfMs - a.selfMs || b.totalMs - a.totalMs || a.key.localeCompare(b.key));

  const spanChildren: Record<string, string[]> = {};
  for (const [k, v] of children.entries()) spanChildren[k] = [...v];

  return {
    name: trace.name,
    format: trace.format,
    spanCount: spansById.size,
    rootSpanId: roots[0] ?? null,
    traceStartMs: round(traceStartMs, 6),
    traceEndMs: round(traceEndMs, 6),
    wallMs: round(wallMs, 6),
    sumSelfMs,
    sumTotalMs,
    parallelismFactor,
    errorCount,
    errorRatePct,
    idleGaps,
    totalIdleMs,
    spanSelfMs,
    spanDepth,
    spanChildren,
    criticalPath,
    stats,
    warnings,
  };
}

function pctDelta(base: number, cand: number): number | null {
  if (Math.abs(base) <= DIFF_EPS) return null;
  return round(((cand - base) / base) * 100, 2);
}

export function formatMs(val: number): string {
  if (Math.abs(val) >= 1000) return `${(val / 1000).toFixed(2)}s`;
  return `${val.toFixed(1)}ms`;
}

export function formatSignedMs(val: number): string {
  const sign = val > DIFF_EPS ? '+' : '';
  return `${sign}${formatMs(val)}`;
}

export function formatPct(val: number | null): string {
  if (val === null) return 'n/a';
  const sign = val > DIFF_EPS ? '+' : '';
  return `${sign}${val.toFixed(1)}%`;
}

export function diffTraces(
  baseAnalysis: TraceAnalysis,
  candAnalysis: TraceAnalysis,
  regressionPctThreshold: number | null = null
): TraceDiffReport {
  const wallDeltaMs = round(candAnalysis.wallMs - baseAnalysis.wallMs, 6);
  const wallDeltaPct = pctDelta(baseAnalysis.wallMs, candAnalysis.wallMs);
  const selfSumDeltaMs = round(candAnalysis.sumSelfMs - baseAnalysis.sumSelfMs, 6);
  const parallelismDelta = round(candAnalysis.parallelismFactor - baseAnalysis.parallelismFactor, 4);
  const spanCountDelta = candAnalysis.spanCount - baseAnalysis.spanCount;
  const errorDelta = candAnalysis.errorCount - baseAnalysis.errorCount;

  const baseStats = new Map(baseAnalysis.stats.map((s) => [s.key, s]));
  const candStats = new Map(candAnalysis.stats.map((s) => [s.key, s]));
  const baseCpOps = new Set(baseAnalysis.criticalPath.opKeys);
  const candCpOps = new Set(candAnalysis.criticalPath.opKeys);

  const enteredCp = [...candCpOps].filter((k) => !baseCpOps.has(k)).sort();
  const exitedCp = [...baseCpOps].filter((k) => !candCpOps.has(k)).sort();
  const retainedCp = [...baseCpOps].filter((k) => candCpOps.has(k)).sort();

  const allKeys = [...new Set([...baseStats.keys(), ...candStats.keys()])].sort();
  const addedOps: string[] = [];
  const removedOps: string[] = [];
  const deltas: SpanDelta[] = [];

  for (const key of allKeys) {
    const b = baseStats.get(key);
    const c = candStats.get(key);
    const inBaseCp = baseCpOps.has(key);
    const inCandCp = candCpOps.has(key);
    const cpShift: CpShift = inBaseCp && inCandCp ? 'retained' : inCandCp ? 'entered' : inBaseCp ? 'exited' : 'none';

    if (!b && c) {
      addedOps.push(key);
      deltas.push({
        key,
        name: c.name,
        service: c.service,
        status: 'added',
        baseCount: 0,
        candCount: c.count,
        countDelta: c.count,
        baseTotalMs: 0,
        candTotalMs: c.totalMs,
        deltaTotalMs: c.totalMs,
        deltaTotalPct: null,
        baseSelfMs: 0,
        candSelfMs: c.selfMs,
        deltaSelfMs: c.selfMs,
        deltaSelfPct: null,
        baseP95Ms: 0,
        candP95Ms: c.p95Ms,
        deltaP95Ms: c.p95Ms,
        baseErrors: 0,
        candErrors: c.errorCount,
        inBaseCp: false,
        inCandCp,
        cpShift,
      });
      continue;
    }

    if (b && !c) {
      removedOps.push(key);
      deltas.push({
        key,
        name: b.name,
        service: b.service,
        status: 'removed',
        baseCount: b.count,
        candCount: 0,
        countDelta: -b.count,
        baseTotalMs: b.totalMs,
        candTotalMs: 0,
        deltaTotalMs: -b.totalMs,
        deltaTotalPct: b.totalMs > DIFF_EPS ? -100 : null,
        baseSelfMs: b.selfMs,
        candSelfMs: 0,
        deltaSelfMs: -b.selfMs,
        deltaSelfPct: b.selfMs > DIFF_EPS ? -100 : null,
        baseP95Ms: b.p95Ms,
        candP95Ms: 0,
        deltaP95Ms: -b.p95Ms,
        baseErrors: b.errorCount,
        candErrors: 0,
        inBaseCp,
        inCandCp: false,
        cpShift,
      });
      continue;
    }

    if (b && c) {
      const dTotal = round(c.totalMs - b.totalMs, 6);
      const dSelf = round(c.selfMs - b.selfMs, 6);
      const dP95 = round(c.p95Ms - b.p95Ms, 6);
      const dTotalPct = pctDelta(b.totalMs, c.totalMs);
      const dSelfPct = pctDelta(b.selfMs, c.selfMs);
      let status: DeltaStatus = 'unchanged';
      if (dTotal > 0.05 || (dTotalPct !== null && dTotalPct > 1.0)) status = 'regressed';
      else if (dTotal < -0.05 || (dTotalPct !== null && dTotalPct < -1.0)) status = 'improved';

      deltas.push({
        key,
        name: c.name,
        service: c.service,
        status,
        baseCount: b.count,
        candCount: c.count,
        countDelta: c.count - b.count,
        baseTotalMs: b.totalMs,
        candTotalMs: c.totalMs,
        deltaTotalMs: dTotal,
        deltaTotalPct: dTotalPct,
        baseSelfMs: b.selfMs,
        candSelfMs: c.selfMs,
        deltaSelfMs: dSelf,
        deltaSelfPct: dSelfPct,
        baseP95Ms: b.p95Ms,
        candP95Ms: c.p95Ms,
        deltaP95Ms: dP95,
        baseErrors: b.errorCount,
        candErrors: c.errorCount,
        inBaseCp,
        inCandCp,
        cpShift,
      });
    }
  }

  deltas.sort((a, b) => Math.abs(b.deltaTotalMs) - Math.abs(a.deltaTotalMs) || a.key.localeCompare(b.key));

  let hasRegression = false;
  if (regressionPctThreshold !== null) {
    if (wallDeltaPct !== null && wallDeltaPct >= regressionPctThreshold) hasRegression = true;
    else if (baseAnalysis.wallMs <= DIFF_EPS && candAnalysis.wallMs > DIFF_EPS) hasRegression = true;
  }

  return {
    baselineName: baseAnalysis.name,
    candidateName: candAnalysis.name,
    baselineAnalysis: baseAnalysis,
    candidateAnalysis: candAnalysis,
    wallDeltaMs,
    wallDeltaPct,
    selfSumDeltaMs,
    parallelismDelta,
    spanCountDelta,
    errorDelta,
    addedOps,
    removedOps,
    enteredCp,
    exitedCp,
    retainedCp,
    deltas,
    hasRegression,
    regressionPctThreshold,
  };
}

export function renderMarkdownReport(report: TraceDiffReport, maxRows = 20): string {
  const base = report.baselineAnalysis;
  const cand = report.candidateAnalysis;
  const direction =
    report.wallDeltaMs > DIFF_EPS ? 'slower' : report.wallDeltaMs < -DIFF_EPS ? 'faster' : 'unchanged';

  const lines: string[] = [
    `## trace-diff: \`${report.baselineName}\` -> \`${report.candidateName}\``,
    '',
    '| Metric | Baseline | Candidate | Delta |',
    '| --- | ---: | ---: | ---: |',
    `| Wall Time | ${formatMs(base.wallMs)} | ${formatMs(cand.wallMs)} | ${formatSignedMs(report.wallDeltaMs)} (${formatPct(report.wallDeltaPct)}, ${direction}) |`,
    `| Sum Self Time | ${formatMs(base.sumSelfMs)} | ${formatMs(cand.sumSelfMs)} | ${formatSignedMs(report.selfSumDeltaMs)} |`,
    `| Parallelism | ${base.parallelismFactor.toFixed(2)}x | ${cand.parallelismFactor.toFixed(2)}x | ${report.parallelismDelta >= 0 ? '+' : ''}${report.parallelismDelta.toFixed(2)}x |`,
    `| Spans | ${base.spanCount} | ${cand.spanCount} | ${report.spanCountDelta >= 0 ? '+' : ''}${report.spanCountDelta} |`,
    `| Errors | ${base.errorCount} | ${cand.errorCount} | ${report.errorDelta >= 0 ? '+' : ''}${report.errorDelta} |`,
    '',
    '### Critical Path Shift',
    '',
  ];

  if (report.enteredCp.length === 0 && report.exitedCp.length === 0) {
    lines.push('No change in operations on the critical path.');
  } else {
    if (report.enteredCp.length > 0) {
      lines.push(`- **Entered**: ${report.enteredCp.map((op) => `\`${op}\``).join(', ')}`);
    }
    if (report.exitedCp.length > 0) {
      lines.push(`- **Exited**: ${report.exitedCp.map((op) => `\`${op}\``).join(', ')}`);
    }
    if (report.retainedCp.length > 0) {
      lines.push(`- **Retained**: ${report.retainedCp.map((op) => `\`${op}\``).join(', ')}`);
    }
  }

  lines.push(
    '',
    '### Operation Deltas',
    '',
    '| Operation | Service | Count | Total Delta | Self Delta | p95 Delta | CP | Status |',
    '| --- | --- | ---: | ---: | ---: | ---: | --- | --- |'
  );

  const cpLabels: Record<CpShift, string> = {
    entered: '+entered',
    exited: '-exited',
    retained: 'retained',
    none: '-',
  };

  for (const d of report.deltas.slice(0, maxRows)) {
    lines.push(
      `| \`${d.name}\` | \`${d.service}\` | ${d.baseCount}->${d.candCount} | ` +
        `${formatSignedMs(d.deltaTotalMs)} (${formatPct(d.deltaTotalPct)}) | ` +
        `${formatSignedMs(d.deltaSelfMs)} | ${formatSignedMs(d.deltaP95Ms)} | ` +
        `${cpLabels[d.cpShift]} | ${d.status} |`
    );
  }

  if (report.deltas.length > maxRows) {
    lines.push('', `_Showing top ${maxRows} of ${report.deltas.length} operations sorted by |delta_total_ms|._`);
  }

  return lines.join('\n') + '\n';
}
