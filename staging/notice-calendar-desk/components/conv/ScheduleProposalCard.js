import { useEffect, useRef, useState } from 'react';
import { hhmm } from '../att/api.js';
import s from '../../styles/att.module.css';
import c from '../../styles/conv.module.css';
import {
  buildContextFromProposal,
  proposalComparison,
  resolveProposalLifecycle,
  safeLongDate
} from './viewModel.mjs';

export default function ScheduleProposalCard({
  id,
  headingRef,
  confirmation,
  campusName,
  localState = {},
  onConfirm,
  onCancel,
  onEditSubmit,
  onPrepareAgain,
  onCheckAgain
}) {
  const [editing, setEditing] = useState(false);
  const firstShift = confirmation?.payload?.version?.shifts?.[0] ?? {};
  const [start, setStart] = useState(firstShift.start ?? '08:00');
  const [end, setEnd] = useState(firstShift.end ?? '15:00');
  const [effectiveFrom, setEffectiveFrom] = useState(confirmation?.payload?.version?.effectiveFrom ?? '');
  const [effectiveTo, setEffectiveTo] = useState(confirmation?.payload?.version?.effectiveTo ?? '');
  const [editError, setEditError] = useState('');
  const [clientExpired, setClientExpired] = useState(false);
  const outcomeRef = useRef(null);
  const editRef = useRef(null);
  const editStartRef = useRef(null);
  const restoreEditFocusRef = useRef(false);

  const lifecycle = resolveProposalLifecycle(confirmation, { ...localState, clientExpired });
  const cmp = proposalComparison(confirmation);
  const impact = confirmation?.preview?.impact ?? {};
  const deptName = confirmation?.department?.name ?? impact.department ?? 'Department';
  const result = localState.result ?? confirmation?.result ?? null;

  useEffect(() => {
    if (!confirmation?.expiresAt || lifecycle.phase !== 'pending') return undefined;
    const msLeft = Date.parse(confirmation.expiresAt) - Date.now();
    if (Number.isNaN(msLeft)) return undefined;
    if (msLeft <= 0) {
      setClientExpired(true);
      return undefined;
    }
    const timer = setTimeout(() => setClientExpired(true), msLeft);
    return () => clearTimeout(timer);
  }, [confirmation?.expiresAt, lifecycle.phase]);

  useEffect(() => {
    if (['executed', 'cancelled', 'superseded', 'conflict', 'expired', 'unknown_outcome'].includes(lifecycle.phase)) {
      outcomeRef.current?.focus();
    }
  }, [lifecycle.phase]);

  useEffect(() => {
    if (editing) editStartRef.current?.focus();
    else if (restoreEditFocusRef.current) {
      restoreEditFocusRef.current = false;
      editRef.current?.focus();
    }
  }, [editing]);

  function handleEditSubmit(e) {
    e.preventDefault();
    setEditError('');
    if (!start || !end || !effectiveFrom) {
      setEditError('Start time, end time, and effective-from date are required.');
      return;
    }
    if (end <= start) {
      setEditError('End time must be after start time.');
      return;
    }
    if (effectiveTo && effectiveTo < effectiveFrom) {
      setEditError('Effective-to date cannot be earlier than effective-from date.');
      return;
    }
    const ctx = buildContextFromProposal(confirmation, {
      start,
      end,
      effectiveFrom,
      effectiveTo: effectiveTo || undefined
    });
    setEditing(false);
    onEditSubmit?.(confirmation.confirmationId, ctx);
  }

  const cardClass = [
    c.proposalCard,
    lifecycle.isMuted ? c.proposalMuted : '',
    lifecycle.phase === 'executed' ? c.proposalExecuted : ''
  ].filter(Boolean).join(' ');

  return (
    <section
      className={cardClass}
      aria-labelledby={id}
      aria-busy={lifecycle.isBusy ? 'true' : undefined}
    >
      <div className={c.proposalHeader}>
        <h3 id={id} ref={headingRef} tabIndex={-1} className={c.cardHeading}>
          Review schedule change · <span lang="hi">समय बदलाव</span>
        </h3>
        <p ref={outcomeRef} tabIndex={-1} className={c.statusPill}>
          {lifecycle.statusText}
        </p>
      </div>

      <ul className={s.chips} aria-label="Scope">
        {campusName && <li className={s.chip}>{campusName}</li>}
        <li className={s.chip}>{deptName}</li>
        <li className={s.chip}>Current v{impact.currentVersion ?? confirmation?.payload?.expectedVersion ?? '?'}</li>
      </ul>

      <div className={c.comparisonGrid}>
        <div className={c.compareCol}>
          <p className={c.compareLabel}>Current</p>
          <dl className={s.kv}>
            <dt>Hours</dt>
            <dd>{cmp.currentHours}</dd>
            <dt>Days</dt>
            <dd>{cmp.currentDays}</dd>
            <dt>Effective</dt>
            <dd>{cmp.currentFrom}</dd>
          </dl>
        </div>
        <div className={c.compareCol}>
          <p className={c.compareLabel}>New</p>
          <dl className={s.kv}>
            <dt>Hours {cmp.hoursChanged && <span className={c.changedTag}>changed</span>}</dt>
            <dd>{cmp.nextHours}</dd>
            <dt>Days {cmp.daysChanged && <span className={c.changedTag}>changed</span>}</dt>
            <dd>{cmp.nextDays}</dd>
            <dt>Effective <span className={c.changedTag}>changed</span></dt>
            <dd>{cmp.nextFrom} ({cmp.effectiveToNote})</dd>
          </dl>
        </div>
      </div>

      <div className={c.impactBox}>
        <p className={c.impactTitle}>Impact preview</p>
        <ul className={c.impactList}>
          <li>
            Staff covered (informative): {typeof impact.employeesAffected === 'number' ? impact.employeesAffected : 'Unavailable'}
          </li>
          <li>
            Individual overrides kept: {typeof impact.individualOverrides === 'number' ? impact.individualOverrides : 0}
          </li>
          <li>
            Event schedules kept: {typeof impact.eventSchedules === 'number' ? impact.eventSchedules : 0}
          </li>
          <li>
            Holidays in range: {typeof impact.holidaysInRange === 'number' ? impact.holidaysInRange : 0}
          </li>
          <li>
            Recorded calculations in range: {typeof impact.recordedCalculations === 'number' ? impact.recordedCalculations : 0}
          </li>
        </ul>
        {impact.sameLevelConflict && (
          <p className={s.warn}>Another department schedule overlaps this date range.</p>
        )}
        {impact.reachesFinalizedMonth && (
          <p className={s.warn}>This change reaches into a finalized attendance month.</p>
        )}
      </div>

      {lifecycle.phase === 'pending' && (
        <p className={c.noticeLine}>
          No schedule has changed yet. Expires at {confirmation?.expiresAt ? hhmm(confirmation.expiresAt) : 'Unavailable'} IST.
        </p>
      )}

      {localState.errorMessage && (
        <p className={s.error} role="alert">
          {localState.errorMessage}
        </p>
      )}

      {lifecycle.phase === 'executed' && result?.schedule && (
        <div className={s.ok} role="status">
          <p className={c.messageText}>
            <strong>{lifecycle.isReplayed ? 'Already saved — no second change was applied.' : 'Published.'}</strong>{' '}
            Saved version {result.schedule.versionNo ?? result.schedule.version} for {deptName}.
          </p>
          <p className={c.metaLine}>
            Recalculate attendance from {safeLongDate(result.recalculateFrom)}.
            {result.returnsToPrevious ? ' Previous hours return after the end date.' : ''}
          </p>
          <div className={c.linkRow}>
            <a href="/hr-attendance" className={s.linkbtn}>Open HR Attendance</a>
          </div>
        </div>
      )}

      {editing && lifecycle.canEdit && (
        <form className={c.editForm} onSubmit={handleEditSubmit}>
          <p className={c.editTitle}>Update proposal details</p>
          {editError && <p className={s.error} role="alert">{editError}</p>}
          <div className={s.row}>
            <label>
              Start time
              <input ref={editStartRef} type="time" value={start} onChange={e => setStart(e.target.value)} required />
            </label>
            <label>
              End time
              <input type="time" value={end} onChange={e => setEnd(e.target.value)} required />
            </label>
            <label>
              Effective from
              <input type="date" value={effectiveFrom} onChange={e => setEffectiveFrom(e.target.value)} required />
            </label>
            <label>
              Effective to (optional)
              <input type="date" value={effectiveTo} onChange={e => setEffectiveTo(e.target.value)} />
            </label>
          </div>
          <div className={c.actionsRow}>
            <button type="button" onClick={() => { restoreEditFocusRef.current = true; setEditing(false); setEditError(''); }}>
              Cancel edit
            </button>
            <button type="submit" className={s.primary}>
              Update preview
            </button>
          </div>
        </form>
      )}

      {(lifecycle.canEdit || lifecycle.canCancel || lifecycle.canConfirm || lifecycle.canPrepareAgain || lifecycle.canCheckAgain) && (
        <div className={c.actionsRow}>
          {lifecycle.canEdit && !editing && (
            <button ref={editRef} type="button" onClick={() => setEditing(true)} disabled={lifecycle.isBusy}>
              Edit
            </button>
          )}
          {lifecycle.canCancel && (
            <button type="button" onClick={() => onCancel?.(confirmation.confirmationId)} disabled={lifecycle.isBusy}>
              Cancel
            </button>
          )}
          {lifecycle.canConfirm && (
            <button
              type="button"
              className={s.primary}
              onClick={() => onConfirm?.(confirmation.confirmationId)}
              disabled={lifecycle.isBusy}
            >
              Confirm and publish — {deptName}
            </button>
          )}
          {lifecycle.canPrepareAgain && (
            <button
              type="button"
              className={s.primary}
              onClick={() => onPrepareAgain?.(confirmation.confirmationId, buildContextFromProposal(confirmation))}
            >
              Prepare again
            </button>
          )}
          {lifecycle.canCheckAgain && (
            <button
              type="button"
              className={s.primary}
              onClick={() => onCheckAgain?.(confirmation.confirmationId)}
            >
              {localState.originalDecision === 'cancel' ? 'Check cancellation status' : 'Check approval result'}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
