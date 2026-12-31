import { Maximize2, X } from 'lucide-react';
import { formatMs, formatPct, formatSignedMs } from '../engine/traceEngine';
import type { Span, SpanDelta, TraceAnalysis } from '../engine/types';
import type { Translations } from '../i18n/translations';

interface SpanInspectorProps {
  side: 'baseline' | 'candidate';
  span: Span;
  analysis: TraceAnalysis;
  delta: SpanDelta | undefined;
  onZoom: (span: Span) => void;
  onClose: () => void;
  t: Translations;
}

export function SpanInspector({ side, span, analysis, delta, onZoom, onClose, t }: SpanInspectorProps) {
  const selfMs = analysis.spanSelfMs[span.id] ?? 0;
  const childCoveredMs = Math.max(0, span.durationMs - selfMs);
  const inCp = analysis.criticalPath.spanIds.includes(span.id);
  const attrs = Object.entries(span.attributes);

  return (
    <section className="inspector" aria-label={t.inspector.title}>
      <div className="inspector-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flexWrap: 'wrap' }}>
          <span className="format-tag">{side}</span>
          <span className="mono" style={{ fontWeight: 600, fontSize: 13 }}>
            {span.name}
          </span>
          <span style={{ fontSize: 12, color: 'var(--ink-subtle)' }}>{span.service}</span>
          {inCp && <span className="pill pill-ochre">{t.flamegraph.onCriticalPath}</span>}
          {span.status === 'error' && <span className="pill pill-crimson">{t.flamegraph.errorStatus}</span>}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button type="button" className="btn btn-sm" onClick={() => onZoom(span)}>
            <Maximize2 size={12} />
            <span>{t.inspector.zoomIn}</span>
          </button>
          <button type="button" className="icon-btn" style={{ width: 28, height: 28 }} onClick={onClose} aria-label={t.inspector.close}>
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="inspector-body">
        <div className="kv-grid">
          <span className="kv-k">{t.inspector.spanId}</span>
          <span className="kv-v">{span.id}</span>
          <span className="kv-k">{t.inspector.parent}</span>
          <span className="kv-v">{span.parentId ?? t.inspector.root}</span>
          <span className="kv-k">{t.inspector.start}</span>
          <span className="kv-v">{formatMs(span.startMs)}</span>
          <span className="kv-k">{t.inspector.end}</span>
          <span className="kv-v">{formatMs(span.endMs)}</span>
          <span className="kv-k">{t.inspector.duration}</span>
          <span className="kv-v">{formatMs(span.durationMs)}</span>
          <span className="kv-k">{t.inspector.selfTime}</span>
          <span className="kv-v">
            {formatMs(selfMs)} ({span.durationMs > 0 ? ((selfMs / span.durationMs) * 100).toFixed(1) : '0.0'}%)
          </span>
          <span className="kv-k">{t.inspector.childTime}</span>
          <span className="kv-v">{formatMs(childCoveredMs)}</span>
          <span className="kv-k">{t.inspector.criticalPath}</span>
          <span className="kv-v">{inCp ? t.inspector.yes : t.inspector.no}</span>
          {span.dependsOn.length > 0 && (
            <>
              <span className="kv-k">{t.inspector.dependsOn}</span>
              <span className="kv-v">{span.dependsOn.join(', ')}</span>
            </>
          )}
          {delta && (
            <>
              <span className="kv-k">{t.inspector.opDelta}</span>
              <span className="kv-v">
                {formatSignedMs(delta.deltaTotalMs)} ({formatPct(delta.deltaTotalPct)}) · {delta.baseCount}→{delta.candCount}
              </span>
            </>
          )}
        </div>

        <div>
          <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--ink-subtle)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 8 }}>
            {t.inspector.attributes}
          </div>
          {attrs.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--ink-subtle)' }}>{t.inspector.noAttributes}</div>
          ) : (
            <div className="kv-grid">
              {attrs.map(([k, v]) => (
                <div key={k} style={{ display: 'contents' }}>
                  <span className="kv-k mono" style={{ fontSize: 11 }}>
                    {k}
                  </span>
                  <span className="kv-v" style={{ fontSize: 11 }}>
                    {typeof v === 'object' ? JSON.stringify(v) : String(v)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
