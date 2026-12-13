import React, { useMemo, useState } from 'react';
import s from '../../styles/admin.module.css';
import { formatIst } from '../../lib/core/client.js';

export default function AuditSection({ events, onRefresh }) {
  const [sourceFilter, setSourceFilter] = useState('all');
  const [actionFilter, setActionFilter] = useState('');
  const [busy, setBusy] = useState(false);

  const filtered = useMemo(() => {
    const q = actionFilter.trim().toLowerCase();
    return (events ?? []).filter(ev => {
      if (sourceFilter !== 'all' && ev.source !== sourceFilter) return false;
      if (q && !String(ev.action ?? '').toLowerCase().includes(q)) return false;
      return true;
    });
  }, [events, sourceFilter, actionFilter]);

  async function refresh() {
    setBusy(true);
    try { await onRefresh(); } finally { setBusy(false); }
  }

  return (
    <section className={s.card} aria-labelledby="audit-heading">
      <h2 id="audit-heading">Institutional Audit History (Read-Only)</h2>
      <p className={s.muted}>
        Bounded administrative and attendance configuration audit events (up to 100 latest entries). Audit records are immutable and cannot be edited or deleted.
      </p>

      <div className={s.grid}>
        <div className={s.field}>
          <label htmlFor="audit-source">Source</label>
          <select id="audit-source" className={s.input} value={sourceFilter} onChange={e => setSourceFilter(e.target.value)}>
            <option value="all">All sources</option>
            <option value="admin">Administration (core)</option>
            <option value="attendance">Attendance configuration</option>
          </select>
        </div>
        <div className={s.field}>
          <label htmlFor="audit-action">Filter by action</label>
          <input
            id="audit-action"
            type="search"
            className={s.input}
            value={actionFilter}
            onChange={e => setActionFilter(e.target.value)}
            placeholder="e.g. create_employee, grant_role"
          />
        </div>
        <div className={s.field}>
          <span className={s.muted}>Refresh</span>
          <button type="button" className={`${s.btn} ${s.btnSecondary}`} onClick={refresh} disabled={busy}>
            {busy ? 'Refreshing…' : 'Refresh audit log'}
          </button>
        </div>
      </div>

      {filtered.length === 0 ? (
        <p className={s.muted}>No audit events match the current filter.</p>
      ) : (
        <div className={s.tableWrap} style={{ marginTop: '0.75rem' }}>
          <table className={s.table}>
            <thead>
              <tr>
                <th scope="col">Time (IST)</th>
                <th scope="col">Source</th>
                <th scope="col">Action</th>
                <th scope="col">Outcome</th>
                <th scope="col">Actor &amp; Target</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((ev, i) => (
                <tr key={`${ev.at}-${ev.action}-${i}`}>
                  <td>{formatIst(ev.at)}</td>
                  <td>{ev.source}</td>
                  <td><code>{ev.action}</code></td>
                  <td>
                    <span className={`${s.badge} ${ev.outcome === 'ok' ? s.badgeOk : s.badgeWarn}`}>
                      {ev.outcome}
                    </span>
                  </td>
                  <td>
                    <div className={s.muted}>Actor: {ev.actor ? `${ev.actor.slice(0, 8)}…` : '—'}</div>
                    {ev.targetId && <div className={s.muted}>Target: {ev.targetId.slice(0, 8)}…</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
