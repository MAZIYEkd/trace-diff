import { useRef, useState } from 'react';
import { Upload, X } from 'lucide-react';
import { parseTrace } from '../engine/traceEngine';
import type { Trace } from '../engine/types';
import type { Translations } from '../i18n/translations';

interface UploadModalProps {
  onClose: () => void;
  onApply: (baseline: Trace, candidate: Trace) => void;
  t: Translations;
}

export function UploadModal({ onClose, onApply, t }: UploadModalProps) {
  const [baseText, setBaseText] = useState('');
  const [candText, setCandText] = useState('');
  const [baseName, setBaseName] = useState('custom_baseline');
  const [candName, setCandName] = useState('custom_candidate');
  const [dragSlot, setDragSlot] = useState<'base' | 'cand' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const baseInputRef = useRef<HTMLInputElement>(null);
  const candInputRef = useRef<HTMLInputElement>(null);

  const readFile = (file: File, slot: 'base' | 'cand') => {
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      const cleanName = file.name.replace(/\.json$/i, '') || (slot === 'base' ? 'baseline' : 'candidate');
      if (slot === 'base') {
        setBaseText(content);
        setBaseName(cleanName);
      } else {
        setCandText(content);
        setCandName(cleanName);
      }
      setError(null);
    };
    reader.readAsText(file);
  };

  const handleApply = () => {
    try {
      if (!baseText.trim() || !candText.trim()) {
        setError(`${t.upload.parseError}: Both baseline and candidate JSON payloads are required.`);
        return;
      }
      const baseJson = JSON.parse(baseText);
      const candJson = JSON.parse(candText);
      const baseTrace = parseTrace(baseJson, baseName);
      const candTrace = parseTrace(candJson, candName);
      onApply(baseTrace, candTrace);
      onClose();
    } catch (err) {
      setError(`${t.upload.parseError}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={t.upload.title} onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h2>{t.upload.title}</h2>
            <p>{t.upload.subtitle}</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t.inspector.close}>
            <X size={14} />
          </button>
        </div>

        <div className="modal-body">
          <div className="upload-grid">
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>{t.upload.baselineSlot}</div>
              <div
                className={`dropzone ${dragSlot === 'base' ? 'dragging' : ''}`}
                onClick={() => baseInputRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragSlot('base');
                }}
                onDragLeave={() => setDragSlot(null)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragSlot(null);
                  const file = e.dataTransfer.files?.[0];
                  if (file) readFile(file, 'base');
                }}
              >
                <Upload size={16} style={{ marginBottom: 4, color: 'var(--ink-subtle)' }} />
                <div>{baseText ? `${t.upload.loaded}: ${baseName}` : t.upload.dropHint}</div>
              </div>
              <input
                ref={baseInputRef}
                type="file"
                accept=".json,application/json"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) readFile(file, 'base');
                }}
              />
              <textarea
                className="paste-area"
                value={baseText}
                onChange={(e) => {
                  setBaseText(e.target.value);
                  setError(null);
                }}
                placeholder={t.upload.pastePlaceholder}
              />
            </div>

            <div>
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>{t.upload.candidateSlot}</div>
              <div
                className={`dropzone ${dragSlot === 'cand' ? 'dragging' : ''}`}
                onClick={() => candInputRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragSlot('cand');
                }}
                onDragLeave={() => setDragSlot(null)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragSlot(null);
                  const file = e.dataTransfer.files?.[0];
                  if (file) readFile(file, 'cand');
                }}
              >
                <Upload size={16} style={{ marginBottom: 4, color: 'var(--ink-subtle)' }} />
                <div>{candText ? `${t.upload.loaded}: ${candName}` : t.upload.dropHint}</div>
              </div>
              <input
                ref={candInputRef}
                type="file"
                accept=".json,application/json"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) readFile(file, 'cand');
                }}
              />
              <textarea
                className="paste-area"
                value={candText}
                onChange={(e) => {
                  setCandText(e.target.value);
                  setError(null);
                }}
                placeholder={t.upload.pastePlaceholder}
              />
            </div>
          </div>

          <div style={{ marginTop: 10, fontSize: 11, color: 'var(--ink-subtle)' }}>{t.upload.formatsHint}</div>
          {error && <div className="error-banner">{error}</div>}
        </div>

        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose}>
            {t.upload.cancel}
          </button>
          <button type="button" className="btn btn-primary" onClick={handleApply}>
            {t.upload.apply}
          </button>
        </div>
      </div>
    </div>
  );
}
