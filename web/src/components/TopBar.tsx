import { ArrowLeft, Moon, Sun } from 'lucide-react';
import { PROFILE_CONFIG } from '../config/profile.config';
import type { Locale } from '../i18n/translations';

interface TopBarProps {
  locale: Locale;
  onLocaleChange: (locale: Locale) => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
}

export function TopBar({ locale, onLocaleChange, theme, onToggleTheme }: TopBarProps) {
  return (
    <header className="topbar">
      <div className="container topbar-inner">
        <div className="topbar-left">
          <a href={PROFILE_CONFIG.homeUrl} className="back-link" rel="noopener noreferrer">
            <ArrowLeft size={14} strokeWidth={1.8} />
            <span>{PROFILE_CONFIG.displayName}</span>
          </a>
          <span className="topbar-sep">/</span>
          <a href={PROFILE_CONFIG.repoUrl} className="repo-title" target="_blank" rel="noopener noreferrer">
            {PROFILE_CONFIG.repoId}
          </a>
          <nav className="suite-links" aria-label="Suite repositories">
            {PROFILE_CONFIG.suite
              .filter((item) => item.id !== PROFILE_CONFIG.repoId)
              .map((item) => (
                <a key={item.id} href={item.url} className="suite-link" rel="noopener noreferrer">
                  {item.label}
                </a>
              ))}
          </nav>
        </div>

        <div className="topbar-right">
          <div className="segmented" role="group" aria-label="Language">
            {(['en', 'zh', 'ja'] as const).map((code) => (
              <button
                key={code}
                type="button"
                className={locale === code ? 'active' : ''}
                onClick={() => onLocaleChange(code)}
              >
                {code === 'en' ? 'EN' : code === 'zh' ? '中文' : '日本語'}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onToggleTheme}
            aria-label={theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme'}
            title={theme === 'light' ? 'Dark mode' : 'Light mode'}
          >
            {theme === 'light' ? <Moon size={14} strokeWidth={1.8} /> : <Sun size={14} strokeWidth={1.8} />}
          </button>
        </div>
      </div>
    </header>
  );
}
