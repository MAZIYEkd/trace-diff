import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import type { Translations } from '../i18n/translations';

interface MarkdownReportViewProps {
  markdown: string;
  t: Translations;
}

export function MarkdownReportView({ markdown, t }: MarkdownReportViewProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(markdown);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      const area = document.createElement('textarea');
      area.value = markdown;
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      document.body.removeChild(area);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div className="markdown-box">
      <div className="panel-header">
        <span className="panel-title">{t.tabs.markdown}</span>
        <button type="button" className="btn btn-sm" onClick={handleCopy}>
          {copied ? <Check size={13} /> : <Copy size={13} />}
          <span>{copied ? t.controls.copied : t.controls.copyMarkdown}</span>
        </button>
      </div>
      <pre className="markdown-pre">{markdown}</pre>
    </div>
  );
}
