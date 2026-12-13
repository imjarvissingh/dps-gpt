import React, { useState } from 'react';
import { CHAT_STATES } from '../../lib/chat/types.js';

const STATE_LABELS = {
  pending: 'Awaiting your review',
  executed: 'Saved',
  cancelled: 'Cancelled',
  superseded: 'Replaced by newer edit'
};

export default function ReportDraftCard({
  confirmation,
  inferenceMode,
  onApprove,
  onCancel,
  onRedraft,
  onRefreshConfirmations
}) {
  const payload = confirmation?.payload || {};
  const [editing, setEditing] = useState(false);
  const [completed, setCompleted] = useState(() => [...(payload.completed || [])]);
  const [pending, setPending] = useState(() => [...(payload.pending || [])]);
  const [notes, setNotes] = useState(payload.notes || '');
  const [submitting, setSubmitting] = useState(false);
  const [outcome, setOutcome] = useState(() => {
    if (confirmation?.state === 'executed' && confirmation?.result) {
      return { status: CHAT_STATES.COMPLETED, result: confirmation.result, confirmation };
    }
    if (confirmation?.state === 'cancelled') {
      return { status: CHAT_STATES.COMPLETED, result: { cancelled: true }, confirmation };
    }
    return null;
  });

  const confState =
    confirmation?.state === 'superseded'
      ? 'superseded'
      : outcome?.confirmation?.state || confirmation?.state || 'pending';
  const isSaved =
    outcome?.status === CHAT_STATES.COMPLETED &&
    confState === 'executed' &&
    Boolean(outcome?.result?.reportId);
  const isCancelled = confState === 'cancelled' || Boolean(outcome?.result?.cancelled);
  const isSuperseded = confState === 'superseded';

  if (isCancelled) {
    return (
      <section className="card" aria-label="Cancelled report draft">
        <p className="msg-text">Report draft cancelled. Nothing was saved.</p>
      </section>
    );
  }

  function updateItem(setter, idx, val) {
    setter((prev) => prev.map((item, i) => (i === idx ? val : item)));
  }

  function removeItem(setter, idx) {
    setter((prev) => prev.filter((_, i) => i !== idx));
  }

  function addItem(setter) {
    setter((prev) => [...prev, '']);
  }

  async function handleSaveEdits() {
    if (submitting || !onRedraft || isSuperseded) return;
    setSubmitting(true);
    setOutcome(null);
    const cleanedCompleted = completed.map((s) => s.trim()).filter(Boolean);
    const cleanedPending = pending.map((s) => s.trim()).filter(Boolean);
    const res = await onRedraft(confirmation.confirmationId, {
      departmentId: payload.departmentId || confirmation?.department?.id,
      reportDate: payload.reportDate,
      completed: cleanedCompleted,
      pending: cleanedPending,
      notes: notes.trim(),
      followUps: cleanedPending.map((title) => ({ title }))
    });
    setSubmitting(false);
    if (res?.error) {
      setOutcome({ error: res.error });
      return;
    }
    setEditing(false);
  }

  async function handleApprove() {
    if (submitting || isSaved || isSuperseded) return;
    setSubmitting(true);
    setOutcome(null);
    const res = await onApprove(confirmation.confirmationId);
    setSubmitting(false);
    setOutcome(res);
  }

  async function handleCancel() {
    if (submitting || isSaved || isSuperseded) return;
    setSubmitting(true);
    const res = await onCancel(confirmation.confirmationId);
    setSubmitting(false);
    setOutcome(res);
  }

  return (
    <section className="card" aria-label="Daily report review">
      <h3>
        Review your report{' '}
        {confirmation?.department?.name && (
          <span className="badge">{confirmation.department.name}</span>
        )}
        {inferenceMode === 'deterministic' && (
          <span className="badge badge-fixture">Rule-based — check carefully</span>
        )}
      </h3>

      <div className="card-row">
        <span>Date: <strong>{payload.reportDate || 'Today (IST)'}</strong></span>
        <span>{STATE_LABELS[confState] || confState}</span>
      </div>

      {isSuperseded && (
        <div className="alert-box is-warn" role="status">
          This draft was replaced by your newer edit. Please review and submit the updated card below.
        </div>
      )}

      <div>
        <strong>Completed activities ({completed.length})</strong>
        <ul className="item-list">
          {completed.map((item, idx) => (
            <li key={idx} className="item-row">
              {editing ? (
                <>
                  <label className="sr-only" htmlFor={`comp-${confirmation?.confirmationId}-${idx}`}>
                    Completed item {idx + 1}
                  </label>
                  <input
                    id={`comp-${confirmation?.confirmationId}-${idx}`}
                    className="item-input"
                    value={item}
                    onChange={(e) => updateItem(setCompleted, idx, e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => removeItem(setCompleted, idx)}
                  >
                    Remove
                  </button>
                </>
              ) : (
                <span lang={/[\u0900-\u097F]/.test(item) ? 'hi' : undefined}>{item}</span>
              )}
            </li>
          ))}
        </ul>
        {editing && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => addItem(setCompleted)}
          >
            + Add completed item
          </button>
        )}
      </div>

      <div>
        <strong>Pending activities ({pending.length})</strong>
        <ul className="item-list">
          {pending.map((item, idx) => (
            <li key={idx} className="item-row">
              {editing ? (
                <>
                  <label className="sr-only" htmlFor={`pend-${confirmation?.confirmationId}-${idx}`}>
                    Pending item {idx + 1}
                  </label>
                  <input
                    id={`pend-${confirmation?.confirmationId}-${idx}`}
                    className="item-input"
                    value={item}
                    onChange={(e) => updateItem(setPending, idx, e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => removeItem(setPending, idx)}
                  >
                    Remove
                  </button>
                </>
              ) : (
                <span lang={/[\u0900-\u097F]/.test(item) ? 'hi' : undefined}>{item}</span>
              )}
            </li>
          ))}
        </ul>
        {editing && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => addItem(setPending)}
          >
            + Add pending item
          </button>
        )}
      </div>

      {editing ? (
        <div>
          <label htmlFor={`notes-${confirmation?.confirmationId}`}>
            <strong>Optional notes</strong>
          </label>
          <input
            id={`notes-${confirmation?.confirmationId}`}
            className="item-input"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Optional notes"
          />
        </div>
      ) : (
        notes && <p className="brand-sub">Notes: {notes}</p>
      )}

      {submitting && (
        <div className="alert-box is-warn" role="status">
          Submitting request...
        </div>
      )}

      {outcome?.error && (
        <div className="alert-box" role="alert">
          {outcome.error.message}
          {outcome.error.code === 'conflict' && onRefreshConfirmations && (
            <div className="actions-row">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={onRefreshConfirmations}
              >
                Refresh pending drafts
              </button>
            </div>
          )}
        </div>
      )}

      {isSaved && (
        <div className="alert-box is-success" role="status">
          <strong>Your report has been saved</strong>
          {outcome.result.replayed ? ' (already saved)' : ''} — Saved at {outcome.result.savedAt}
          {Array.isArray(outcome.result.taskIds) && outcome.result.taskIds.length > 0 && (
            <span> · Created {outcome.result.taskIds.length} follow-up task(s)</span>
          )}
          <div className="brand-sub">Record ID: <code>{outcome.result.reportId}</code></div>
        </div>
      )}

      {!isSaved && !isSuperseded && (
        <div className="actions-row">
          {editing ? (
            <>
              <button
                type="button"
                className="btn"
                disabled={submitting}
                onClick={handleSaveEdits}
              >
                {submitting ? 'Updating...' : 'Save changes & update preview'}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={submitting}
                onClick={() => setEditing(false)}
              >
                Discard edits
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn"
                disabled={submitting}
                onClick={handleApprove}
              >
                {submitting ? 'Submitting...' : outcome?.error?.retryable ? 'Try again' : 'Confirm and submit'}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={submitting}
                onClick={() => setEditing(true)}
              >
                Edit
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={submitting}
                onClick={handleCancel}
              >
                Cancel
              </button>
            </>
          )}
        </div>
      )}
    </section>
  );
}
