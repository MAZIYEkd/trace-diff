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

// Timestamps are whole nanoseconds at best, so less than half a nanosecond is floating-point noise.
const EPS = 5e-7;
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

/** Every event phase in the Trace Event Format. Another field that happens to be named "ph" is not one. */
const CHROME_PHASES = new Set('BEXIiCbnestfPNODSTpFMVvRc(),');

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
    // Any event will do: files often open with metadata events, which carry no timestamp.
    if (data.some((item) => isRecord(item) && typeof item.ph === 'string' && CHROME_PHASES.has(item.ph))) return 'chrome';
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

/** A finished Chrome span with its bounds in whole nanoseconds from the start of the trace. */
interface ChromeSpan {
  span: Span;
  order: number;
  thread: string;
  startNs: number;
  endNs: number;
  fromBegin: boolean;
  beginParent: string | null;
}

/**
 * Links each span without an explicit parent to the innermost span around it on the same thread.
 * Begin/end pairs already know which pair they were opened in, so another pair counts only if it is
 * that one; a complete ("X") event in between is closer and wins.
 */
function inferChromeParents(entries: ChromeSpan[]): void {
  const byThread = new Map<string, ChromeSpan[]>();
  for (const entry of entries) {
    const list = byThread.get(entry.thread);
    if (list) list.push(entry);
    else byThread.set(entry.thread, [entry]);
  }
  for (const group of byThread.values()) {
    group.sort((a, b) => a.startNs - b.startNs || b.endNs - a.endNs || a.order - b.order);
    const stack: ChromeSpan[] = [];
    for (const entry of group) {
      while (stack.length > 0 && stack[stack.length - 1].endNs < entry.startNs) stack.pop();
      if (entry.span.parentId === null) {
        entry.span.parentId = entry.beginParent;
        for (let i = stack.length - 1; i >= 0; i--) {
          const outer = stack[i];
          if (outer.endNs < entry.endNs) continue;
          if (entry.fromBegin && outer.fromBegin && outer.span.id !== entry.beginParent) continue;
          entry.span.parentId = outer.span.id;
          break;
        }
      }
      stack.push(entry);
    }
  }
}

function firstGiven(...values: unknown[]): unknown {
  return values.find((v) => v != null && v !== '') ?? null;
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

  // Events may be written in any order, and begin/end pairs only match up in time order.
  const timed: Array<{ tsUs: number; ev: Record<string, unknown> }> = [];
  for (const ev of events) {
    if (!isRecord(ev) || (ev.ph !== 'X' && ev.ph !== 'B' && ev.ph !== 'E') || ev.ts == null) continue;
    const tsUs = Number(ev.ts);
    if (!Number.isFinite(tsUs)) {
      warnings.push(`Skipping Chrome event '${String(ev.name)}' with invalid timestamp.`);
      continue;
    }
    timed.push({ tsUs, ev });
  }
  timed.sort((a, b) => a.tsUs - b.tsUs);

  // Subtract the origin before converting: large timestamps in float milliseconds lose the last
  // digits, and a child would then seem to end after its parent.
  const originUs = timed.find(({ ev }) => ev.ph !== 'E')?.tsUs ?? null;
  const baseUs = originUs ?? 0;
  const toNs = (offsetUs: number) => Math.floor(offsetUs * 1000 + 0.5);

  interface OpenFrame {
    id: string;
    order: number;
    name: string;
    startNs: number;
    args: Record<string, unknown>;
    cat: unknown;
    pid: unknown;
    tid: unknown;
    thread: string;
  }

  const entries: ChromeSpan[] = [];
  const openStacks = new Map<string, OpenFrame[]>();
  const usedIds = new Set<string>();
  let repeatedIds = 0;
  let lastNs = 0;

  /** Uses the event's own id if it is still free. Chrome also uses `id` to group events. */
  const claimId = (args: Record<string, unknown>, ev: Record<string, unknown>, order: number): string => {
    const given = firstGiven(args.id, ev.id);
    const wanted = given !== null ? String(given) : `chrome-${order}`;
    let id = wanted;
    if (usedIds.has(id)) {
      if (given !== null) repeatedIds += 1;
      id = `${wanted}#${order}`;
      while (usedIds.has(id)) id += "'";
    }
    usedIds.add(id);
    return id;
  };

  const finish = (
    begin: OpenFrame,
    args: Record<string, unknown>,
    endNs: number,
    fromBegin: boolean,
    beginParent: string | null
  ) => {
    const parentRaw = firstGiven(args.parentId, args.parent_id);
    const attributes: Record<string, unknown> = { ...args };
    if (begin.cat && !('category' in attributes)) attributes.category = String(begin.cat);
    attributes.pid = begin.pid;
    attributes.tid = begin.tid;
    const span = makeSpan({
      id: begin.id,
      parentId: parentRaw !== null ? String(parentRaw) : null,
      name: begin.name,
      service: serviceLabel(String(begin.pid), String(begin.tid), args),
      startMs: begin.startNs / 1_000_000,
      durationMs: (endNs - begin.startNs) / 1_000_000,
      status: normalizeStatus(args.status || (args.error ? 'error' : 'ok')),
      attributes,
      dependsOn: parseDependsOn(firstGiven(args.dependsOn, args.depends_on)),
    });
    entries.push({
      span,
      order: begin.order,
      thread: begin.thread,
      startNs: begin.startNs,
      endNs,
      fromBegin,
      beginParent,
    });
  };

  timed.forEach(({ tsUs, ev }, index) => {
    const order = index + 1;
    const startUs = tsUs - baseUs;
    const startNs = toNs(startUs);
    lastNs = Math.max(lastNs, startNs);
    const pid = ev.pid ?? 0;
    const tid = ev.tid ?? 0;
    const thread = `${String(pid)}:${String(tid)}`;
    const args = isRecord(ev.args) ? ev.args : {};

    if (ev.ph === 'E') {
      const stack = openStacks.get(thread);
      const begin = stack?.pop();
      if (!stack || !begin) {
        warnings.push(
          `Unmatched Chrome 'E' event '${String(ev.name)}' on pid=${String(pid)}, tid=${String(tid)}; ignored.`
        );
        return;
      }
      finish(begin, { ...begin.args, ...args }, startNs, true, stack[stack.length - 1]?.id ?? null);
      return;
    }

    const begin: OpenFrame = {
      id: claimId(args, ev, order),
      order,
      name: String(ev.name || 'unnamed'),
      startNs,
      args,
      cat: ev.cat,
      pid,
      tid,
      thread,
    };
    if (ev.ph === 'B') {
      const stack = openStacks.get(thread);
      if (stack) stack.push(begin);
      else openStacks.set(thread, [begin]);
      return;
    }

    let durUs = Number(ev.dur ?? 0);
    if (!Number.isFinite(durUs)) durUs = 0;
    if (durUs < 0) {
      warnings.push(`Clock skew detected on Chrome event '${String(ev.name)}': negative duration clamped to 0 ms.`);
      durUs = 0;
    }
    const endNs = toNs(startUs + durUs);
    lastNs = Math.max(lastNs, endNs);
    finish(begin, args, endNs, false, null);
  });

  for (const stack of openStacks.values()) {
    for (let begin = stack.pop(); begin; begin = stack.pop()) {
      warnings.push(
        `Unclosed Chrome 'B' event '${begin.name}' on pid=${String(begin.pid)}, tid=${String(begin.tid)}; closed at trace end.`
      );
      finish(begin, begin.args, lastNs, true, stack[stack.length - 1]?.id ?? null);
    }
  }

  if (repeatedIds > 0) {
    warnings.push(
      `${repeatedIds} Chrome event(s) repeat an id used earlier in the file; each was kept under an id of its own.`
    );
  }

  inferChromeParents(entries);
  const metadata: Record<string, unknown> = isRecord(data) && isRecord(data.metadata) ? { ...data.metadata } : {};
  if (originUs !== null) metadata.origin_ms = originUs / 1000;
  return { name, format: 'chrome', spans: entries.map((e) => e.span), metadata, warnings };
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

/** Hands out spans going back in time: the one that ended last before a given moment. */
class LatestFirst {
  private readonly spans: Span[];
  private next = 0;
  /** Binary heap of indices into `spans`, most preferred on top. */
  private readonly running: number[] = [];

  constructor(spans: Span[], private readonly compare: (a: Span, b: Span) => number) {
    this.spans = [...spans].sort((a, b) => b.endMs - a.endMs);
  }

  /** Returns the span with the latest end inside [lower, upper]; `upper` must not grow between calls. */
  pick(lower: number, upper: number): Span | null {
    const { spans, running } = this;
    let limit = upper;
    for (;;) {
      while (this.next < spans.length && spans[this.next].endMs >= limit - EPS) {
        this.push(this.next);
        this.next += 1;
      }
      while (running.length > 0) {
        const span = spans[running[0]];
        if (Math.min(span.endMs, upper) > Math.max(span.startMs, lower) + EPS) return span;
        this.popTop();
      }
      if (this.next === spans.length || spans[this.next].endMs <= lower + EPS) return null;
      limit = spans[this.next].endMs;
    }
  }

  private before(a: number, b: number): boolean {
    return (this.compare(this.spans[a], this.spans[b]) || a - b) < 0;
  }

  private push(index: number): void {
    const heap = this.running;
    heap.push(index);
    let i = heap.length - 1;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (!this.before(heap[i], heap[up])) break;
      [heap[i], heap[up]] = [heap[up], heap[i]];
      i = up;
    }
  }

  private popTop(): void {
    const heap = this.running;
    const last = heap.pop()!;
    if (heap.length === 0) return;
    heap[0] = last;
    let i = 0;
    for (;;) {
      let best = i;
      for (const child of [2 * i + 1, 2 * i + 2]) {
        if (child < heap.length && this.before(heap[child], heap[best])) best = child;
      }
      if (best === i) return;
      [heap[i], heap[best]] = [heap[best], heap[i]];
      i = best;
    }
  }
}

/** A stretch of one span that the backward walk is working through. */
interface PathWindow {
  span: Span;
  start: number;
  end: number;
  children: LatestFirst;
  /** The span that begins where the rest of this window ends. */
  after: Span | null;
  followed: Set<string>;
}

/**
 * Walks back from the end of the trace, always continuing with what the next span was waiting for.
 *
 * Inside a span that is an explicit `dependsOn` predecessor of the span just left, otherwise the
 * child that ended last; time in between belongs to the enclosing span. Every moment in which some
 * span runs is on the path, except while a `dependsOn` edge outside any running parent is waiting.
 */
function computeCriticalPath(
  spansById: Map<string, Span>,
  children: Map<string, string[]>,
  wallMs: number,
  traceStartMs: number,
  traceEndMs: number
): CriticalPathResult {
  const segments: CriticalPathSegment[] = [];
  const openIds = new Set<string>();

  const emit = (span: Span, start: number, end: number) => {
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

  /** The `dependsOn` target of `span` that finished last, if it finished inside (lower, upper]. */
  const predecessor = (span: Span, lower: number, upper: number, followed: Set<string>): Span | null => {
    let best: Span | null = null;
    for (const depId of span.dependsOn) {
      const dep = spansById.get(depId);
      if (!dep || openIds.has(depId) || followed.has(depId)) continue;
      if (dep.endMs > lower + EPS && dep.endMs <= upper + EPS) {
        if (!best || dep.endMs > best.endMs || (dep.endMs === best.endMs && dep.durationMs > best.durationMs)) {
          best = dep;
        }
      }
    }
    return best;
  };

  /** Attributes [start, end] of a span to itself and its descendants. Not recursive: traces nest deeply. */
  const walk = (first: Span, firstStart: number, firstEnd: number, firstAfter: Span | null) => {
    const stack: PathWindow[] = [];
    const enter = (span: Span, start: number, end: number, after: Span | null) => {
      if (end <= start + EPS) return;
      openIds.add(span.id);
      const kids = (children.get(span.id) ?? []).filter((id) => !openIds.has(id)).map((id) => spansById.get(id)!);
      stack.push({
        span,
        start,
        end,
        children: new LatestFirst(kids, (a, b) => b.durationMs - a.durationMs),
        after,
        followed: new Set(),
      });
    };

    enter(first, firstStart, firstEnd, firstAfter);
    while (stack.length > 0) {
      const win = stack[stack.length - 1];
      let step: Span | null = null;
      if (win.end > win.start + EPS) {
        if (win.after && win.after.dependsOn.length > 0) {
          step = predecessor(win.after, win.start, win.end, win.followed);
          if (step) win.followed.add(step.id);
        }
        step ??= win.children.pick(win.start, win.end);
        if (!step) emit(win.span, win.start, win.end);
      }
      if (!step) {
        openIds.delete(win.span.id);
        stack.pop();
        continue;
      }
      const stepEnd = Math.min(step.endMs, win.end);
      const stepStart = Math.min(Math.max(step.startMs, win.start), stepEnd);
      emit(win.span, stepEnd, win.end);
      win.end = stepStart;
      win.after = step;
      enter(step, stepStart, stepEnd, null);
    }
  };

  /** The span or its nearest ancestor that was already running just before `moment`. */
  const runningOwner = (span: Span, moment: number): Span | null => {
    const seen = new Set<string>();
    let current: Span | undefined = span;
    while (current && !seen.has(current.id)) {
      if (current.startMs < moment - EPS && current.endMs >= moment - EPS) return current;
      seen.add(current.id);
      current = current.parentId ? spansById.get(current.parentId) : undefined;
    }
    return null;
  };

  const isChild = (span: Span) => (span.parentId !== null && spansById.has(span.parentId) ? 1 : 0);
  const everything = new LatestFirst(
    [...spansById.values()],
    (a, b) => isChild(a) - isChild(b) || b.durationMs - a.durationMs
  );
  const followed = new Set<string>();
  let moment = traceEndMs;
  let left: Span | null = null;
  while (moment > traceStartMs + EPS) {
    // The span just left may be a child that outlived its parent: go back to whichever ancestor
    // was running, then to an explicit predecessor, then to any span at all.
    let step: Span | null = left ? runningOwner(left, moment) : null;
    const after: Span | null = step && step !== left ? left : null;
    if (!step && left) {
      step = predecessor(left, traceStartMs, moment, followed);
      if (step) followed.add(step.id);
    }
    step ??= everything.pick(traceStartMs, moment);
    if (!step) break;
    const done = segments.length;
    walk(step, step.startMs, Math.min(step.endMs, moment), after);
    moment = Math.min(step.startMs, moment);
    left = segments.length > done ? spansById.get(segments[segments.length - 1].spanId)! : step;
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
  for (let next = 0; next < queue.length; next++) {
    const [sid, d] = queue[next];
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
