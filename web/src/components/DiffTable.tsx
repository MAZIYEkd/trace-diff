import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Search } from 'lucide-react';
import { formatMs, formatPct, formatSignedMs } from '../engine/traceEngine';
import type { DeltaStatus, SpanDelta } from '../engine/types';
import type { Translations } from '../i18n/translations';

type SortKey =
  | 'name'
  | 'service'
  | 'candCount'
  | 'baseTotalMs'
  | 'candTotalMs'
  | 'deltaTotalMs'
  | 'deltaSelfMs'
  | 'deltaP95Ms';

interface DiffTableProps {
  deltas: SpanDelta[];
  t: Translations;
}

export function DiffTable({ deltas, t }: DiffTableProps) {
  const [sortKey, setSortKey] = useState<SortKey>('deltaTotalMs');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [filterText, setFilterText] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | DeltaStatus>('all');

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'name' || key === 'service' ? 'asc' : 'desc');
    }
  };

  const filteredRows = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    const rows = deltas.filter((row) => {
      if (statusFilter !== 'all' && row.status !== statusFilter) return false;
      if (q && !row.name.toLowerCase().includes(q) && !row.service.toLowerCase().includes(q)) return false;
      return true;
    });
    rows.sort((a, b) => {
      let cmp = 0;
      if (sortKey === 'name') cmp = a.name.localeCompare(b.name);
      else if (sortKey === 'service') cmp = a.service.localeCompare(b.service);
      else cmp = a[sortKey] - b[sortKey];
      return sortDir === 'asc' ? cmp : -cmp;
    });
    return rows;
  }, [deltas, filterText, statusFilter, sortKey, sortDir]);

  const sortIcon = (key: SortKey) => {
    if (sortKey !== key) return null;
    return sortDir === 'desc' ? <ArrowDown size={11} style={{ marginLeft: 3 }} /> : <ArrowUp size={11} style={{ marginLeft: 3 }} />;
  };

  const statusPill = (status: DeltaStatus) => {
    const cls =
      status === 'regressed'
        ? 'pill-crimson'
        : status === 'improved'
        ? 'pill-sage'
        : status === 'added'
        ? 'pill-ochre'
        : status === 'removed'
        ? 'pill-slate'
        : 'pill-neutral';
    return <span className={`pill ${cls}`}>{status}</span>;
  };

  return (
    <div className="table-wrap">
      <div className="table-toolbar">
        <div className="search-box">
          <Search size={13} className="search-icon" />
          <input
            type="text"
            className="search-input"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder={t.table.filterPlaceholder}
          />
        </div>
        <div className="segmented" role="group" aria-label="Status filter">
          {(
            [
              ['all', t.table.all],
              ['regressed', t.table.regressed],
              ['improved', t.table.improved],
              ['added', t.table.added],
              ['removed', t.table.removed],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              className={statusFilter === val ? 'active' : ''}
              onClick={() => setStatusFilter(val)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <table className="diff-table">
        <thead>
          <tr>
            <th onClick={() => toggleSort('name')}>
              {t.table.operation}
              {sortIcon('name')}
            </th>
            <th onClick={() => toggleSort('service')}>
              {t.table.service}
              {sortIcon('service')}
            </th>
            <th className="num" onClick={() => toggleSort('candCount')}>
              {t.table.count}
              {sortIcon('candCount')}
            </th>
            <th className="num" onClick={() => toggleSort('baseTotalMs')}>
              {t.table.baseTotal}
              {sortIcon('baseTotalMs')}
            </th>
            <th className="num" onClick={() => toggleSort('candTotalMs')}>
              {t.table.candTotal}
              {sortIcon('candTotalMs')}
            </th>
            <th className="num" onClick={() => toggleSort('deltaTotalMs')}>
              {t.table.deltaTotal}
              {sortIcon('deltaTotalMs')}
            </th>
            <th className="num" onClick={() => toggleSort('deltaSelfMs')}>
              {t.table.deltaSelf}
              {sortIcon('deltaSelfMs')}
            </th>
            <th className="num" onClick={() => toggleSort('deltaP95Ms')}>
              {t.table.p95Delta}
              {sortIcon('deltaP95Ms')}
            </th>
            <th>{t.table.cp}</th>
            <th>{t.table.status}</th>
          </tr>
        </thead>
        <tbody>
          {filteredRows.length === 0 ? (
            <tr>
              <td colSpan={10} style={{ textAlign: 'center', padding: 24, color: 'var(--ink-subtle)' }}>
                {t.table.noRows}
              </td>
            </tr>
          ) : (
            filteredRows.map((row) => {
              const deltaColor =
                row.deltaTotalMs > 0.05
                  ? 'var(--crimson-ink)'
                  : row.deltaTotalMs < -0.05
                  ? 'var(--sage-ink)'
                  : 'var(--ink-muted)';
              return (
                <tr key={row.key}>
                  <td>
                    <span className="op-name">{row.name}</span>
                  </td>
                  <td>
                    <span className="op-svc">{row.service}</span>
                  </td>
                  <td className="num mono">
                    {row.baseCount}→{row.candCount}
                  </td>
                  <td className="num mono" style={{ color: 'var(--ink-muted)' }}>
                    {formatMs(row.baseTotalMs)}
                  </td>
                  <td className="num mono">{formatMs(row.candTotalMs)}</td>
                  <td className="num mono" style={{ color: deltaColor, fontWeight: 500 }}>
                    {formatSignedMs(row.deltaTotalMs)}{' '}
                    <span style={{ fontWeight: 400, opacity: 0.8 }}>({formatPct(row.deltaTotalPct)})</span>
                  </td>
                  <td className="num mono" style={{ color: 'var(--ink-muted)' }}>
                    {formatSignedMs(row.deltaSelfMs)}
                  </td>
                  <td className="num mono" style={{ color: 'var(--ink-muted)' }}>
                    {formatSignedMs(row.deltaP95Ms)}
                  </td>
                  <td>
                    {row.cpShift === 'entered' && <span className="pill pill-ochre">+in</span>}
                    {row.cpShift === 'exited' && <span className="pill pill-sage">−out</span>}
                    {row.cpShift === 'retained' && <span className="pill pill-neutral">yes</span>}
                    {row.cpShift === 'none' && <span style={{ color: 'var(--ink-faint)' }}>—</span>}
                  </td>
                  <td>{statusPill(row.status)}</td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
