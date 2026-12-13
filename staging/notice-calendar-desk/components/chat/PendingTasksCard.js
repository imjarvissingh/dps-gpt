import React, { useState } from 'react';

const STATUS_LABELS = {
  pending: 'Pending',
  in_progress: 'In progress',
  blocked: 'Blocked',
  completed: 'Completed'
};

export default function PendingTasksCard({ tasks, totalCount, onRequestTaskStatus, onConfirmDecision }) {
  const [localTasks, setLocalTasks] = useState(() => (tasks || []).map((t) => ({ ...t })));
  const [pendingConf, setPendingConf] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [feedback, setFeedback] = useState(null);

  async function handleStartStatusChange(task, newStatus) {
    if (busyId || !onRequestTaskStatus || newStatus === task.status) return;
    setBusyId(task.id);
    setFeedback(null);
    const res = await onRequestTaskStatus({
      taskId: task.id,
      status: newStatus,
      expectedVersion: task.version
    });
    setBusyId(null);
    if (res?.error) {
      setFeedback({ isError: true, text: res.error.message });
      return;
    }
    if (res?.confirmation) {
      setPendingConf({ taskId: task.id, confirmation: res.confirmation, targetStatus: newStatus });
    }
  }

  async function handleDecision(decision) {
    if (!pendingConf || busyId || !onConfirmDecision) return;
    setBusyId(pendingConf.taskId);
    const res = await onConfirmDecision(pendingConf.confirmation.confirmationId, decision);
    setBusyId(null);
    if (res?.error) {
      setFeedback({ isError: true, text: res.error.message });
      return;
    }
    if (decision === 'approve' && res?.confirmation?.state === 'executed' && res?.result) {
      setLocalTasks((prev) =>
        prev.map((t) =>
          t.id === pendingConf.taskId
            ? { ...t, status: res.result.status, version: res.result.version }
            : t
        )
      );
      setFeedback({
        isError: false,
        text: `Task updated to ${STATUS_LABELS[res.result.status] || res.result.status}.`
      });
    } else if (decision === 'cancel') {
      setFeedback({ isError: false, text: 'Task update cancelled.' });
    }
    setPendingConf(null);
  }

  return (
    <section className="card" aria-label="Pending operational tasks">
      <h3>
        Operational Tasks ({typeof totalCount === 'number' ? totalCount : localTasks.length})
      </h3>

      {feedback && (
        <div className={`alert-box ${feedback.isError ? '' : 'is-success'}`} role="status">
          {feedback.text}
        </div>
      )}

      {pendingConf && (
        <div className="alert-box is-warn" role="region" aria-label="Confirm task update">
          <strong>Confirm task update:</strong> Change status to{' '}
          <strong>{STATUS_LABELS[pendingConf.targetStatus] || pendingConf.targetStatus}</strong>?
          <div className="actions-row">
            <button
              type="button"
              className="btn btn-sm"
              disabled={Boolean(busyId)}
              onClick={() => handleDecision('approve')}
            >
              Approve update
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={Boolean(busyId)}
              onClick={() => handleDecision('cancel')}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {localTasks.length === 0 ? (
        <p className="msg-text">No pending tasks found in scope.</p>
      ) : (
        <ul className="item-list">
          {localTasks.map((t) => (
            <li key={t.id} className="item-row">
              <span className={`badge ${t.status === 'completed' ? 'badge-ok' : 'badge-fixture'}`}>
                {STATUS_LABELS[t.status] || t.status}
              </span>
              <span className="item-input">{t.title}</span>
              <span className="brand-sub">
                {t.department || ''}
                {t.dueDate ? ` · Due ${t.dueDate}` : ''}
              </span>
              {t.canUpdate && t.status !== 'completed' && (
                <label className="sr-only" htmlFor={`task-status-${t.id}`}>
                  Update status for {t.title}
                </label>
              )}
              {t.canUpdate && t.status !== 'completed' && (
                <select
                  id={`task-status-${t.id}`}
                  className="item-input"
                  value={t.status}
                  disabled={busyId === t.id}
                  onChange={(e) => handleStartStatusChange(t, e.target.value)}
                  aria-label={`Change status for ${t.title}`}
                >
                  <option value="pending">Pending</option>
                  <option value="in_progress">In progress</option>
                  <option value="blocked">Blocked</option>
                  <option value="completed">Completed</option>
                </select>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
