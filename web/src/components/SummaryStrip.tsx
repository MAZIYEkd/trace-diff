import { formatMs, formatPct, formatSignedMs } from '../engine/traceEngine';
import type { TraceDiffReport } from '../engine/types';
import type { Translations } from '../i18n/translations';

interface SummaryStripProps {
  report: TraceDiffReport;
  t: Translations;
}

export function SummaryStrip({ report, t }: SummaryStripProps) {
  const base = report.baselineAnalysis;
  const cand = report.candidateAnalysis;

  const isFaster = report.wallDeltaMs < -1e-6;
  const isSlower = report.wallDeltaMs > 1e-6;
  const wallPillClass = isFaster ? 'pill-sage' : isSlower ? 'pill-crimson' : 'pill-neutral';
  const wallLabel = isFaster ? t.summary.faster : isSlower ? t.summary.slower : t.summary.unchanged;

  const errorClass =
    report.errorDelta > 0 ? 'pill-crimson' : report.errorDelta < 0 ? 'pill-sage' : 'pill-neutral';

  const shortOp = (opKey: string) => {
    const idx = opKey.indexOf('::');
    return idx >= 0 ? opKey.slice(idx + 2) : opKey;
  };

  return (
    <section aria-label="Differential summary">
      <div className="summary-grid">
        <div className="summary-cell">
          <div className="summary-label">{t.summary.wallTime}</div>
          <div className="summary-value-row">
            <span className="summary-value">{formatMs(cand.wallMs)}</span>
            <span className={`pill ${wallPillClass}`}>
              {formatPct(report.wallDeltaPct)}
            </span>
          </div>
          <div className="summary-sub">
            {formatMs(base.wallMs)} → {formatMs(cand.wallMs)} ({formatSignedMs(report.wallDeltaMs)}, {wallLabel})
          </div>
        </div>

        <div className="summary-cell">
          <div className="summary-label">{t.summary.criticalPath}</div>
          <div className="summary-value-row">
            <span className="summary-value">{formatMs(cand.criticalPath.totalMs)}</span>
            <span className="pill pill-neutral">{cand.criticalPath.coveragePct.toFixed(0)}%</span>
          </div>
          <div className="summary-sub">
            +{report.enteredCp.length} {t.summary.entered.toLowerCase()} · -{report.exitedCp.length}{' '}
            {t.summary.exited.toLowerCase()}
          </div>
        </div>

        <div className="summary-cell">
          <div className="summary-label">{t.summary.parallelism}</div>
          <div className="summary-value-row">
            <span className="summary-value">{cand.parallelismFactor.toFixed(2)}x</span>
            <span
              className={`pill ${
                report.parallelismDelta > 0.02
                  ? 'pill-sage'
                  : report.parallelismDelta < -0.02
                  ? 'pill-ochre'
                  : 'pill-neutral'
              }`}
            >
              {report.parallelismDelta >= 0 ? '+' : ''}
              {report.parallelismDelta.toFixed(2)}x
            </span>
          </div>
          <div className="summary-sub">
            {base.parallelismFactor.toFixed(2)}x → {cand.parallelismFactor.toFixed(2)}x
          </div>
        </div>

        <div className="summary-cell">
          <div className="summary-label">
            {t.summary.spans} / {t.summary.errors}
          </div>
          <div className="summary-value-row">
            <span className="summary-value">{cand.spanCount}</span>
            <span className="summary-sub">
              ({report.spanCountDelta >= 0 ? '+' : ''}
              {report.spanCountDelta})
            </span>
            <span className={`pill ${errorClass}`}>
              {cand.errorCount} err
            </span>
          </div>
          <div className="summary-sub">
            +{report.addedOps.length} {t.summary.added} · -{report.removedOps.length} {t.summary.removed}
          </div>
        </div>
      </div>

      <div className="cp-shift-bar">
        <span className="cp-shift-title">{t.summary.cpShift}</span>
        <div className="cp-shift-items">
          {report.enteredCp.length === 0 && report.exitedCp.length === 0 ? (
            <span style={{ color: 'var(--ink-subtle)' }}>{t.summary.noCpShift}</span>
          ) : (
            <>
              {report.enteredCp.map((op) => (
                <span key={`in-${op}`} className="pill pill-ochre" title={op}>
                  + {shortOp(op)}
                </span>
              ))}
              {report.exitedCp.map((op) => (
                <span key={`out-${op}`} className="pill pill-sage" title={op}>
                  − {shortOp(op)}
                </span>
              ))}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
