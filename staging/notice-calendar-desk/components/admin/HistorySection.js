import React, { useCallback, useEffect, useMemo, useState } from 'react';
import s from '../../styles/admin.module.css';
import { coreApi, formatIst, newId, todayIst } from '../../lib/core/client.js';

export default function HistorySection({ campus, overview, onRefreshOverview, announce }) {
  const canScheduleRead = campus.cCaps.has('schedule.read');
  const canPolicyRead = campus.cCaps.has('campus.read');
  const canScheduleWrite = campus.cCaps.has('schedule.write');
  const canPolicyWrite = campus.cCaps.has('policy.write');

  const [kind, setKind] = useState(canPolicyRead ? 'policy' : 'schedule');
  const scheduleDefs = useMemo(() => {
    const out = [];
    if (overview?.campusDefault?.definitionId) {
      out.push({
        id: overview.campusDefault.definitionId,
        label: `Campus Default — ${overview.campusDefault.name}`,
        version: overview.campusDefault.version
      });
    }
    for (const d of overview?.departments ?? []) {
      if (d.definitionId) {
        out.push({
          id: d.definitionId,
          label: `Department — ${d.name}`,
          version: d.version
        });
      }
    }
    return out;
  }, [overview]);

  const [definitionId, setDefinitionId] = useState('');
  const activeDef = scheduleDefs.find(d => d.id === definitionId) ?? scheduleDefs[0] ?? null;

  const [versions, setVersions] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Inline restore confirmation state
  const [restoreTarget, setRestoreTarget] = useState(null);
  const [restoreDate, setRestoreDate] = useState(() => todayIst());
  const [restoreReason, setRestoreReason] = useState('');
  const [restoreBusy, setRestoreBusy] = useState(false);

  const loadHistory = useCallback(async () => {
    if (kind === 'policy' && !canPolicyRead) return;
    if (kind === 'schedule' && (!canScheduleRead || !activeDef?.id)) return;
    setLoading(true);
    setError('');
    try {
      const params =
        kind === 'policy'
          ? { kind: 'policy', campusId: campus.campusId }
          : { kind: 'schedule', definitionId: activeDef.id };
      const res = await coreApi.read('config_history', params);
      setVersions(res.versions ?? []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [kind, canPolicyRead, canScheduleRead, campus.campusId, activeDef?.id]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  function openRestore(v) {
    setRestoreTarget(v);
    setRestoreDate(todayIst());
    setRestoreReason('');
    setNotice('');
    setError('');
  }

  async function confirmRestore(e) {
    e.preventDefault();
    if (!restoreTarget || restoreBusy) return;
    if (!restoreReason.trim()) {
      setError('Enter a brief reason for restoring this configuration version.');
      return;
    }
    setRestoreBusy(true);
    setError('');
    setNotice('');
    try {
      const payload =
        kind === 'policy'
          ? {
              kind: 'policy',
              sourceVersionId: restoreTarget.versionId,
              effectiveFrom: restoreDate,
              expectedVersionNo: overview?.policy?.latestVersionNo ?? versions[0]?.versionNo ?? 0
            }
          : {
              kind: 'schedule',
              sourceVersionId: restoreTarget.versionId,
              effectiveFrom: restoreDate,
              expectedVersion: activeDef?.version ?? 1
            };
      const res = await coreApi.write('restore_version', payload, newId());
      setNotice(
        `Restored version v${restoreTarget.versionNo} as a new effective-dated version starting ${restoreDate}. Previous history remains immutable.`
      );
      announce('Configuration version restored as a new version.');
      setRestoreTarget(null);
      await onRefreshOverview();
      await loadHistory();
      void res;
    } catch (err) {
      setError(
        err.status === 409
          ? `${err.message} Reload history and confirm the latest version before retrying.`
          : err.message
      );
      announce(err.message);
    } finally {
      setRestoreBusy(false);
    }
  }

  const canRestoreCurrentKind = (kind === 'policy' && canPolicyWrite) || (kind === 'schedule' && canScheduleWrite);

  return (
    <section className={s.card} aria-labelledby="history-heading">
      <h2 id="history-heading">Configuration History &amp; Safe Restoration</h2>
      <p className={s.muted}>
        Configuration versions are append-only. Restoring a prior version publishes a <strong>new</strong> effective-dated version
        without altering historical records or finalized months.
      </p>

      <div className={s.grid}>
        <div className={s.field}>
          <label htmlFor="history-kind">Configuration Category</label>
          <select
            id="history-kind"
            className={s.input}
            value={kind}
            onChange={e => { setKind(e.target.value); setRestoreTarget(null); }}
          >
            {canPolicyRead && <option value="policy">Attendance Policy Thresholds</option>}
            {canScheduleRead && <option value="schedule">Standing Schedules (Default &amp; Department)</option>}
          </select>
        </div>

        {kind === 'schedule' && (
          <div className={s.field}>
            <label htmlFor="history-schedule-def">Schedule Definition</label>
            <select
              id="history-schedule-def"
              className={s.input}
              value={activeDef?.id ?? ''}
              onChange={e => { setDefinitionId(e.target.value); setRestoreTarget(null); }}
            >
              {scheduleDefs.map(d => (
                <option key={d.id} value={d.id}>
                  {d.label} (v{d.version})
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {error && (
        <div className={s.alert} role="alert" style={{ marginTop: '0.75rem' }}>
          {error}
        </div>
      )}
      {notice && (
        <div className={`${s.alert} ${s.alertOk}`} role="status" style={{ marginTop: '0.75rem' }}>
          {notice}
        </div>
      )}

      {restoreTarget && (
        <form className={s.confirmBox} onSubmit={confirmRestore} aria-labelledby="restore-confirm-title">
          <h3 id="restore-confirm-title">Confirm Restoration of Version v{restoreTarget.versionNo}</h3>
          <p className={s.muted}>
            This creates a new configuration version copied from v{restoreTarget.versionNo} (originally effective {restoreTarget.effectiveFrom}).
            Historical versions and finalized attendance months will not be modified.
          </p>
          <div className={s.grid}>
            <div className={s.field}>
              <label htmlFor="restore-date">New Effective From Date</label>
              <input
                id="restore-date"
                type="date"
                className={s.input}
                value={restoreDate}
                onChange={e => setRestoreDate(e.target.value)}
                required
              />
            </div>
            <div className={s.field}>
              <label htmlFor="restore-reason">Reason for Restoration</label>
              <input
                id="restore-reason"
                className={s.input}
                value={restoreReason}
                onChange={e => setRestoreReason(e.target.value)}
                placeholder="e.g. Revert temporary winter thresholds"
                maxLength={120}
                required
              />
            </div>
          </div>
          <div className={s.actions} style={{ marginTop: '0.75rem' }}>
            <button type="submit" className={s.btn} disabled={restoreBusy}>
              {restoreBusy ? 'Publishing…' : 'Confirm & publish restored version'}
            </button>
            <button type="button" className={`${s.btn} ${s.btnSecondary}`} onClick={() => setRestoreTarget(null)} disabled={restoreBusy}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <p role="status">Loading configuration history…</p>
      ) : versions.length === 0 ? (
        <p className={s.muted}>No configuration versions recorded for this selection.</p>
      ) : (
        <div className={s.tableWrap} style={{ marginTop: '0.75rem' }}>
          <table className={s.table}>
            <thead>
              <tr>
                <th scope="col">Version</th>
                <th scope="col">Effective</th>
                <th scope="col">Details</th>
                <th scope="col">Recorded</th>
                {canRestoreCurrentKind && <th scope="col">Action</th>}
              </tr>
            </thead>
            <tbody>
              {versions.map((v, idx) => (
                <tr key={v.versionId}>
                  <td>
                    <strong>v{v.versionNo}</strong>{' '}
                    <span className={`${s.badge} ${idx === 0 ? s.badgeOk : ''}`}>
                      {idx === 0 ? 'Latest' : 'Superseded'}
                    </span>
                  </td>
                  <td>{v.effectiveFrom}{v.effectiveTo ? ` → ${v.effectiveTo}` : ''}</td>
                  <td>
                    {kind === 'policy' ? (
                      <span>
                        Grace {v.graceLateMinutes}m · Early {v.earlyDepartureMinutes}m · Half-day {v.halfDayThresholdMinutes}m · Min work {v.minWorkingMinutes}m · Correction {v.correctionDeadlineDays}d
                      </span>
                    ) : (
                      <span>
                        {v.dayKind} · Days {(v.weekdays ?? []).join(',')} · Shifts {Array.isArray(v.shifts) ? v.shifts.map(sh => `${sh.start}-${sh.end}`).join(', ') : 'none'}
                      </span>
                    )}
                  </td>
                  <td>
                    <div>{formatIst(v.createdAt)}</div>
                    <div className={s.muted}>{v.createdBy ? `By ${v.createdBy.slice(0, 8)}…` : 'Seeded / system'}</div>
                  </td>
                  {canRestoreCurrentKind && (
                    <td>
                      <button
                        type="button"
                        className={`${s.btn} ${s.btnSecondary}`}
                        onClick={() => openRestore(v)}
                        disabled={restoreBusy}
                      >
                        Restore as new version
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
