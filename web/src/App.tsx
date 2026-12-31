import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Lock, RotateCcw, Search, Upload } from 'lucide-react';
import { DiffTable } from './components/DiffTable';
import { Flamegraph } from './components/Flamegraph';
import { MarkdownReportView } from './components/MarkdownReportView';
import { SpanInspector } from './components/SpanInspector';
import { SummaryStrip } from './components/SummaryStrip';
import { TopBar } from './components/TopBar';
import { UploadModal } from './components/UploadModal';
import { PROFILE_CONFIG } from './config/profile.config';
import { SAMPLE_DATASETS } from './engine/sampleLoader';
import { analyzeTrace, diffTraces, parseTrace, renderMarkdownReport } from './engine/traceEngine';
import type { Span, Trace } from './engine/types';
import { TRANSLATIONS, type Locale } from './i18n/translations';

type ViewTab = 'diff' | 'baseline' | 'candidate' | 'stats' | 'markdown';
type DiffLayout = 'side-by-side' | 'stacked';

const THEME_STORAGE_KEY = 'trace-diff-theme-v1';
const LOCALE_STORAGE_KEY = 'trace-diff-locale-v1';

export function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      return localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });

  const [locale, setLocale] = useState<Locale>(() => {
    try {
      const saved = localStorage.getItem(LOCALE_STORAGE_KEY);
      if (saved === 'en' || saved === 'zh' || saved === 'ja') return saved;
    } catch {
      // ignore storage errors
    }
    return 'en';
  });

  const [selectedSampleId, setSelectedSampleId] = useState<'checkout' | 'rag' | 'ci' | 'custom'>('checkout');
  const [customPair, setCustomPair] = useState<{ baseline: Trace; candidate: Trace } | null>(null);
  const [activeTab, setActiveTab] = useState<ViewTab>('diff');
  const [diffLayout, setDiffLayout] = useState<DiffLayout>('side-by-side');
  const [highlightCp, setHighlightCp] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [zoomWindow, setZoomWindow] = useState<[number, number] | null>(null);
  const [selectedSpan, setSelectedSpan] = useState<{ side: 'baseline' | 'candidate'; span: Span } | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [cliCopied, setCliCopied] = useState(false);

  const searchRef = useRef<HTMLInputElement>(null);
  const t = TRANSLATIONS[locale];

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  useEffect(() => {
    try {
      localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
      // ignore
    }
  }, [locale]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

      if (e.key === 'Escape') {
        if (uploadOpen) {
          setUploadOpen(false);
        } else {
          setSelectedSpan(null);
        }
        return;
      }
      if (inInput) return;
      if (e.key === '/') {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (e.key.toLowerCase() === 'c') {
        setHighlightCp((prev) => !prev);
      } else if (e.key.toLowerCase() === 'r') {
        setZoomWindow(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [uploadOpen]);

  const { baselineTrace, candidateTrace } = useMemo(() => {
    if (selectedSampleId === 'custom' && customPair) {
      return { baselineTrace: customPair.baseline, candidateTrace: customPair.candidate };
    }
    const sample = SAMPLE_DATASETS.find((s) => s.id === selectedSampleId) ?? SAMPLE_DATASETS[0];
    return {
      baselineTrace: parseTrace(sample.baselineData, sample.baselineName),
      candidateTrace: parseTrace(sample.candidateData, sample.candidateName),
    };
  }, [selectedSampleId, customPair]);

  const baselineAnalysis = useMemo(() => analyzeTrace(baselineTrace), [baselineTrace]);
  const candidateAnalysis = useMemo(() => analyzeTrace(candidateTrace), [candidateTrace]);
  const report = useMemo(
    () => diffTraces(baselineAnalysis, candidateAnalysis),
    [baselineAnalysis, candidateAnalysis]
  );
  const markdown = useMemo(() => renderMarkdownReport(report), [report]);
  const deltaByKey = useMemo(() => new Map(report.deltas.map((d) => [d.key, d])), [report.deltas]);

  const sharedMaxMs = Math.max(baselineAnalysis.wallMs, candidateAnalysis.wallMs, 1);

  const handleSelectSample = (id: 'checkout' | 'rag' | 'ci') => {
    setSelectedSampleId(id);
    setZoomWindow(null);
    setSelectedSpan(null);
  };

  const handleApplyCustom = (baseline: Trace, candidate: Trace) => {
    setCustomPair({ baseline, candidate });
    setSelectedSampleId('custom');
    setZoomWindow(null);
    setSelectedSpan(null);
    setActiveTab('diff');
  };

  const handleSelectSpan = (side: 'baseline' | 'candidate', span: Span) => {
    setSelectedSpan({ side, span });
    if (span.durationMs > 0) {
      const pad = span.durationMs * 0.08;
      setZoomWindow([Math.max(0, span.startMs - pad), span.endMs + pad]);
    }
  };

  const cliCommand =
    selectedSampleId === 'custom'
      ? 'python -m trace_diff diff baseline.json candidate.json --markdown --fail-on-regression-pct 15'
      : `python -m trace_diff diff samples/${baselineTrace.name}.json samples/${candidateTrace.name}.json --markdown --fail-on-regression-pct 15`;

  const copyCli = async () => {
    try {
      await navigator.clipboard.writeText(cliCommand);
      setCliCopied(true);
      setTimeout(() => setCliCopied(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="page-shell">
      <TopBar
        locale={locale}
        onLocaleChange={setLocale}
        theme={theme}
        onToggleTheme={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
      />

      <main className="container">
        <section className="hero">
          <div className="hero-row">
            <div>
              <h1>trace-diff</h1>
              <p className="hero-sub">{t.tagline}</p>
              <div className="privacy-line">
                <Lock size={12} strokeWidth={2} />
                <span>{t.privacyBadge}</span>
              </div>
            </div>
            <button type="button" className="btn btn-primary" onClick={() => setUploadOpen(true)}>
              <Upload size={14} strokeWidth={2} />
              <span>{t.uploadButton}</span>
            </button>
          </div>
        </section>

        <section className="dataset-strip" aria-label={t.sampleLabel}>
          {SAMPLE_DATASETS.map((sample) => (
            <button
              key={sample.id}
              type="button"
              className={`dataset-card ${selectedSampleId === sample.id ? 'active' : ''}`}
              onClick={() => handleSelectSample(sample.id)}
            >
              <div className="dataset-card-head">
                <span className="dataset-title">{t.samples[sample.id].title}</span>
                <span className="format-tag">{sample.format}</span>
              </div>
              <span className="dataset-summary">{t.samples[sample.id].summary}</span>
            </button>
          ))}
        </section>

        <SummaryStrip report={report} t={t} />

        <div className="view-bar">
          <div className="tab-list" role="tablist">
            {(['diff', 'baseline', 'candidate', 'stats', 'markdown'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={activeTab === tab}
                className={`tab-btn ${activeTab === tab ? 'active' : ''}`}
                onClick={() => setActiveTab(tab)}
              >
                {t.tabs[tab]}
              </button>
            ))}
          </div>
          <span className="shortcuts-hint">{t.controls.shortcutsHint}</span>
        </div>

        {(activeTab === 'diff' || activeTab === 'baseline' || activeTab === 'candidate') && (
          <>
            <div className="toolbar">
              <div className="toolbar-group">
                <div className="search-box">
                  <Search size={13} className="search-icon" />
                  <input
                    ref={searchRef}
                    type="text"
                    className="search-input"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={t.controls.searchPlaceholder}
                  />
                </div>
                <button
                  type="button"
                  className={`btn btn-sm ${highlightCp ? 'btn-active' : ''}`}
                  onClick={() => setHighlightCp((prev) => !prev)}
                >
                  {t.controls.highlightCp}
                </button>
                {zoomWindow && (
                  <button type="button" className="btn btn-sm" onClick={() => setZoomWindow(null)}>
                    <RotateCcw size={12} />
                    <span>{t.controls.resetZoom}</span>
                  </button>
                )}
              </div>

              {activeTab === 'diff' && (
                <div className="toolbar-group">
                  <span style={{ fontSize: 11, color: 'var(--ink-subtle)' }}>{t.controls.scaleShared}</span>
                  <div className="segmented" role="group" aria-label={t.controls.diffLayout}>
                    <button
                      type="button"
                      className={diffLayout === 'side-by-side' ? 'active' : ''}
                      onClick={() => setDiffLayout('side-by-side')}
                    >
                      {t.controls.sideBySide}
                    </button>
                    <button
                      type="button"
                      className={diffLayout === 'stacked' ? 'active' : ''}
                      onClick={() => setDiffLayout('stacked')}
                    >
                      {t.controls.stacked}
                    </button>
                  </div>
                </div>
              )}
            </div>

            {activeTab === 'diff' && (
              <div className={diffLayout === 'side-by-side' ? 'diff-grid' : 'diff-stacked'}>
                <Flamegraph
                  title={t.flamegraph.baselineTitle}
                  side="baseline"
                  trace={baselineTrace}
                  analysis={baselineAnalysis}
                  maxTimeMs={sharedMaxMs}
                  highlightCp={highlightCp}
                  searchQuery={searchQuery}
                  zoomWindow={zoomWindow}
                  selectedSpanId={selectedSpan?.side === 'baseline' ? selectedSpan.span.id : null}
                  deltaByKey={deltaByKey}
                  onSelectSpan={handleSelectSpan}
                  t={t}
                />
                <Flamegraph
                  title={t.flamegraph.candidateTitle}
                  side="candidate"
                  trace={candidateTrace}
                  analysis={candidateAnalysis}
                  maxTimeMs={sharedMaxMs}
                  highlightCp={highlightCp}
                  searchQuery={searchQuery}
                  zoomWindow={zoomWindow}
                  selectedSpanId={selectedSpan?.side === 'candidate' ? selectedSpan.span.id : null}
                  deltaByKey={deltaByKey}
                  onSelectSpan={handleSelectSpan}
                  t={t}
                />
              </div>
            )}

            {activeTab === 'baseline' && (
              <div className="diff-stacked">
                <Flamegraph
                  title={t.flamegraph.baselineTitle}
                  side="baseline"
                  trace={baselineTrace}
                  analysis={baselineAnalysis}
                  maxTimeMs={baselineAnalysis.wallMs}
                  highlightCp={highlightCp}
                  searchQuery={searchQuery}
                  zoomWindow={zoomWindow}
                  selectedSpanId={selectedSpan?.side === 'baseline' ? selectedSpan.span.id : null}
                  deltaByKey={deltaByKey}
                  onSelectSpan={handleSelectSpan}
                  t={t}
                />
              </div>
            )}

            {activeTab === 'candidate' && (
              <div className="diff-stacked">
                <Flamegraph
                  title={t.flamegraph.candidateTitle}
                  side="candidate"
                  trace={candidateTrace}
                  analysis={candidateAnalysis}
                  maxTimeMs={candidateAnalysis.wallMs}
                  highlightCp={highlightCp}
                  searchQuery={searchQuery}
                  zoomWindow={zoomWindow}
                  selectedSpanId={selectedSpan?.side === 'candidate' ? selectedSpan.span.id : null}
                  deltaByKey={deltaByKey}
                  onSelectSpan={handleSelectSpan}
                  t={t}
                />
              </div>
            )}

            {selectedSpan && (
              <SpanInspector
                side={selectedSpan.side}
                span={selectedSpan.span}
                analysis={selectedSpan.side === 'baseline' ? baselineAnalysis : candidateAnalysis}
                delta={deltaByKey.get(selectedSpan.span.opKey)}
                onZoom={(span) => {
                  const pad = Math.max(span.durationMs * 0.05, 0.5);
                  setZoomWindow([Math.max(0, span.startMs - pad), span.endMs + pad]);
                }}
                onClose={() => setSelectedSpan(null)}
                t={t}
              />
            )}
          </>
        )}

        {activeTab === 'stats' && <DiffTable deltas={report.deltas} t={t} />}
        {activeTab === 'markdown' && <MarkdownReportView markdown={markdown} t={t} />}

        <section className="notes-section">
          <h2 className="notes-heading">{t.methodology.title}</h2>
          <div className="notes-grid">
            <div className="note-card">
              <h3>{t.methodology.selfTimeTitle}</h3>
              <p>{t.methodology.selfTimeBody}</p>
            </div>
            <div className="note-card">
              <h3>{t.methodology.cpTitle}</h3>
              <p>{t.methodology.cpBody}</p>
            </div>
            <div className="note-card">
              <h3>{t.methodology.limitsTitle}</h3>
              <p>{t.methodology.limitsBody}</p>
            </div>
          </div>

          <div className="cli-snippet">
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 11, color: 'var(--ink-subtle)', marginBottom: 4 }}>{t.cliLabel}</div>
              <code className="cli-code">{cliCommand}</code>
            </div>
            <button type="button" className="btn btn-sm" onClick={copyCli}>
              {cliCopied ? <Check size={12} /> : <Copy size={12} />}
              <span>{cliCopied ? t.controls.copied : 'Copy'}</span>
            </button>
          </div>
        </section>
      </main>

      <footer className="footer">
        <div className="container footer-inner">
          <div>
            <strong>{PROFILE_CONFIG.displayName}</strong> · {PROFILE_CONFIG.affiliation}
          </div>
          <div className="footer-links">
            <a href={PROFILE_CONFIG.homeUrl} rel="noopener noreferrer">
              Home
            </a>
            <a href={PROFILE_CONFIG.repoUrl} target="_blank" rel="noopener noreferrer">
              GitHub
            </a>
            {PROFILE_CONFIG.suite
              .filter((s) => s.id !== PROFILE_CONFIG.repoId)
              .map((s) => (
                <a key={s.id} href={s.url} rel="noopener noreferrer">
                  {s.label}
                </a>
              ))}
          </div>
        </div>
      </footer>

      {uploadOpen && <UploadModal onClose={() => setUploadOpen(false)} onApply={handleApplyCustom} t={t} />}
    </div>
  );
}

export default App;
