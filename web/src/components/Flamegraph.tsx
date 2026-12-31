import { useMemo, useState } from 'react';
import { formatMs, formatSignedMs } from '../engine/traceEngine';
import type { Span, SpanDelta, Trace, TraceAnalysis } from '../engine/types';
import type { Translations } from '../i18n/translations';

interface FlamegraphProps {
  title: string;
  side: 'baseline' | 'candidate';
  trace: Trace;
  analysis: TraceAnalysis;
  maxTimeMs: number;
  highlightCp: boolean;
  searchQuery: string;
  zoomWindow: [number, number] | null;
  selectedSpanId: string | null;
  deltaByKey: Map<string, SpanDelta>;
  onSelectSpan: (side: 'baseline' | 'candidate', span: Span) => void;
  t: Translations;
}

const SERVICE_FILLS = [
  'var(--span-alt-1)',
  'var(--span-alt-2)',
  'var(--span-alt-3)',
  'var(--span-alt-4)',
  'var(--span-alt-5)',
  'var(--span-alt-6)',
  'var(--span-base)',
];

function serviceFill(service: string): string {
  let hash = 0;
  for (let i = 0; i < service.length; i++) {
    hash = (hash * 31 + service.charCodeAt(i)) >>> 0;
  }
  return SERVICE_FILLS[hash % SERVICE_FILLS.length];
}

export function Flamegraph({
  title,
  side,
  trace,
  analysis,
  maxTimeMs,
  highlightCp,
  searchQuery,
  zoomWindow,
  selectedSpanId,
  deltaByKey,
  onSelectSpan,
  t,
}: FlamegraphProps) {
  const [hoverInfo, setHoverInfo] = useState<{ span: Span; x: number; y: number } | null>(null);

  const cpSet = useMemo(() => new Set(analysis.criticalPath.spanIds), [analysis.criticalPath.spanIds]);

  const query = searchQuery.trim().toLowerCase();

  const [winStart, winEnd] = useMemo<[number, number]>(() => {
    if (zoomWindow && zoomWindow[1] > zoomWindow[0]) {
      return zoomWindow;
    }
    return [0, Math.max(maxTimeMs, analysis.wallMs, 1)];
  }, [zoomWindow, maxTimeMs, analysis.wallMs]);

  const winDuration = Math.max(winEnd - winStart, 0.001);

  const { rows, maxDepth, matchCount } = useMemo(() => {
    let maxD = 0;
    let matches = 0;
    const placed: Array<{ span: Span; depth: number; isMatch: boolean }> = [];
    for (const span of trace.spans) {
      if (span.endMs < winStart || span.startMs > winEnd) continue;
      const depth = analysis.spanDepth[span.id] ?? 0;
      if (depth > maxD) maxD = depth;
      const isMatch =
        query.length > 0 &&
        (span.name.toLowerCase().includes(query) ||
          span.service.toLowerCase().includes(query) ||
          span.id.toLowerCase().includes(query));
      if (isMatch) matches += 1;
      placed.push({ span, depth, isMatch });
    }
    return { rows: placed, maxDepth: maxD, matchCount: matches };
  }, [trace.spans, analysis.spanDepth, winStart, winEnd, query]);

  const ticks = useMemo(() => {
    const count = 5;
    const out: Array<{ pct: number; label: string }> = [];
    for (let i = 0; i <= count; i++) {
      const pct = (i / count) * 100;
      const val = winStart + (winDuration * i) / count;
      out.push({ pct, label: formatMs(val) });
    }
    return out;
  }, [winStart, winDuration]);

  const rowHeight = 28;
  const totalHeight = Math.max((maxDepth + 1) * rowHeight + 8, 56);

  const hoveredDelta = hoverInfo ? deltaByKey.get(hoverInfo.span.opKey) : undefined;

  return (
    <div className="panel">
      <div className="panel-header">
        <div className="panel-title-group">
          <span className="panel-title">{title}</span>
          <span className="format-tag">{trace.format}</span>
          {query.length > 0 && (
            <span className="pill pill-slate">
              {matchCount} {t.flamegraph.matches}
            </span>
          )}
        </div>
        <div className="panel-meta">
          {formatMs(analysis.wallMs)} · {analysis.spanCount} spans · {analysis.parallelismFactor.toFixed(2)}x
        </div>
      </div>

      <div className="flame-scroll">
        {trace.spans.length === 0 ? (
          <div style={{ padding: '24px 0', textAlign: 'center', color: 'var(--ink-subtle)', fontSize: 12 }}>
            {t.flamegraph.emptyState}
          </div>
        ) : (
          <div className="flame-canvas">
            <div className="flame-ruler">
              {ticks.map((tick, idx) => (
                <div
                  key={idx}
                  className="flame-tick"
                  style={{
                    left: `${tick.pct}%`,
                    transform: idx === ticks.length - 1 ? 'translateX(-100%)' : undefined,
                  }}
                >
                  {tick.label}
                </div>
              ))}
            </div>

            <div className="flame-rows" style={{ height: totalHeight }}>
              {rows.map(({ span, depth, isMatch }) => {
                const clippedStart = Math.max(span.startMs, winStart);
                const clippedEnd = Math.min(span.endMs, winEnd);
                const leftPct = ((clippedStart - winStart) / winDuration) * 100;
                const widthPct = Math.max(((clippedEnd - clippedStart) / winDuration) * 100, 0.35);
                const isCp = cpSet.has(span.id);
                const isSelected = selectedSpanId === span.id;
                const isDimmed = (query.length > 0 && !isMatch) || (query.length === 0 && highlightCp && !isCp);

                const classNames = [
                  'flame-bar',
                  isDimmed ? 'dimmed' : '',
                  highlightCp && isCp ? 'critical' : '',
                  isSelected ? 'selected' : '',
                  isMatch ? 'search-match' : '',
                  span.status === 'error' ? 'error-span' : '',
                ]
                  .filter(Boolean)
                  .join(' ');

                return (
                  <div
                    key={span.id}
                    role="button"
                    tabIndex={0}
                    className={classNames}
                    style={{
                      left: `${leftPct}%`,
                      width: `${Math.min(widthPct, 100 - leftPct)}%`,
                      top: depth * rowHeight,
                      background: serviceFill(span.service),
                    }}
                    onClick={() => onSelectSpan(side, span)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelectSpan(side, span);
                      }
                    }}
                    onMouseEnter={(e) => setHoverInfo({ span, x: e.clientX, y: e.clientY })}
                    onMouseMove={(e) => setHoverInfo({ span, x: e.clientX, y: e.clientY })}
                    onMouseLeave={() => setHoverInfo(null)}
                  >
                    <span className="flame-bar-label">{span.name}</span>
                    {widthPct > 10 && <span className="flame-bar-dur">{formatMs(span.durationMs)}</span>}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {hoverInfo && (
        <div
          className="flame-tooltip"
          style={{
            left: Math.min(hoverInfo.x + 14, window.innerWidth - 300),
            top: Math.min(hoverInfo.y + 14, window.innerHeight - 210),
          }}
        >
          <div className="tooltip-title">{hoverInfo.span.name}</div>
          <div className="tooltip-svc">
            {t.flamegraph.service}: {hoverInfo.span.service}
          </div>
          <div className="tooltip-grid">
            <span className="tooltip-key">{t.flamegraph.start}</span>
            <span className="tooltip-val">{formatMs(hoverInfo.span.startMs)}</span>
            <span className="tooltip-key">{t.flamegraph.duration}</span>
            <span className="tooltip-val">{formatMs(hoverInfo.span.durationMs)}</span>
            <span className="tooltip-key">{t.flamegraph.selfTime}</span>
            <span className="tooltip-val">{formatMs(analysis.spanSelfMs[hoverInfo.span.id] ?? 0)}</span>
            {hoveredDelta && (
              <>
                <span className="tooltip-key">{t.flamegraph.deltaVsBase}</span>
                <span
                  className="tooltip-val"
                  style={{
                    color:
                      hoveredDelta.deltaTotalMs > 0.05
                        ? 'var(--crimson-ink)'
                        : hoveredDelta.deltaTotalMs < -0.05
                        ? 'var(--sage-ink)'
                        : 'var(--ink-primary)',
                  }}
                >
                  {formatSignedMs(hoveredDelta.deltaTotalMs)}
                </span>
              </>
            )}
          </div>
          <div className="tooltip-badges">
            {cpSet.has(hoverInfo.span.id) && (
              <span className="pill pill-ochre">{t.flamegraph.onCriticalPath}</span>
            )}
            {hoverInfo.span.status === 'error' && (
              <span className="pill pill-crimson">{t.flamegraph.errorStatus}</span>
            )}
            <span style={{ fontSize: 10, color: 'var(--ink-faint)', marginLeft: 'auto', alignSelf: 'center' }}>
              {t.flamegraph.clickToInspect}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
