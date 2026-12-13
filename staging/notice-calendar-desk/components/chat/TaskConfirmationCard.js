import React, { useState } from 'react';
import { CHAT_STATES } from '../../lib/chat/types.js';

export default function TaskConfirmationCard({ confirmation, onApprove, onCancel }) {
  const payload = confirmation?.payload || {};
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

  const confState = outcome?.confirmation?.state || confirmation?.state || 'pending';
  const isSaved =
    outcome?.status === CHAT_STATES.COMPLETED &&
    confState === 'executed' &&
    Boolean(outcome?.result?.taskId);
  const isCancelled = confState === 'cancelled' || Boolean(outcome?.result?.cancelled);
  const isSuperseded = confState === 'superseded';

  if (isCancelled) {
    return (
      <section className="card" aria-label="Cancelled task action">
        <p className="msg-text">Task change cancelled. Nothing was saved.</p>
      </section>
    );
  }

  async function handleDecision(decision) {
    if (submitting || isSaved || isSuperseded) return;
    setSubmitting(true);
    setOutcome(null);
    const fn = decision === 'approve' ? onApprove : onCancel;
    const res = await fn(confirmation.confirmationId);
    setSubmitting(false);
    setOutcome(res);
  }

  const isCreate = confirmation?.action === 'create_task';

  return (
    <section className="card" aria-label={isCreate ? 'Confirm new task' : 'Confirm task update'}>
      <h3>
        {isCreate ? 'Review new task' : 'Review task update'}{' '}
        {confirmation?.department?.name && (
          <span className="badge">{confirmation.department.name}</span>
        )}
      </h3>

      <div className="card-row">
        <span>
          Task: <strong>{payload.title || 'Operational task'}</strong>
        </span>
        {!isCreate && payload.status && (
          <span>
            New status: <strong>{payload.status.replace('_', ' ')}</strong>
          </span>
        )}
        {payload.dueDate && (
          <span>
            Due: <strong>{payload.dueDate}</strong>
          </span>
        )}
      </div>

      {submitting && (
        <div className="alert-box is-warn" role="status">
          Saving task...
        </div>
      )}

      {outcome?.error && (
        <div className="alert-box" role="alert">
          {outcome.error.message}
        </div>
      )}

      {isSaved && (
        <div className="alert-box is-success" role="status">
          <strong>{isCreate ? 'Task created' : 'Task updated'}</strong>
          {outcome.result.replayed ? ' (already saved)' : ''} — Status:{' '}
          {String(outcome.result.status || 'pending').replace('_', ' ')}
          <span className="brand-sub"> · Record ID: <code>{outcome.result.taskId}</code></span>
        </div>
      )}

      {!isSaved && !isSuperseded && (
        <div className="actions-row">
          <button
            type="button"
            className="btn"
            disabled={submitting}
            onClick={() => handleDecision('approve')}
          >
            {submitting ? 'Saving...' : 'Approve'}
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={submitting}
            onClick={() => handleDecision('cancel')}
          >
            Cancel
          </button>
        </div>
      )}
    </section>
  );
}
