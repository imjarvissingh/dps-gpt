import React from 'react';
import ReportDraftCard from './ReportDraftCard.js';
import TaskConfirmationCard from './TaskConfirmationCard.js';
import PendingTasksCard from './PendingTasksCard.js';
import LeadershipSummaryCard from './LeadershipSummaryCard.js';
import { CHAT_STATES } from '../../lib/chat/types.js';

export default function MessageList({
  messages,
  onApproveConfirmation,
  onCancelConfirmation,
  onRedraftReport,
  onRefreshConfirmations,
  onRequestTaskStatus,
  onConfirmTaskDecision,
  onOpenManualReport,
  onSelectSuggestion,
  onRetryMessage
}) {
  return (
    <div className="chat-container">
      {messages.map((msg) => {
        if (msg.role === 'user') {
          return (
            <div key={msg.id} className="msg-row">
              <div className="msg-user" lang={/[\u0900-\u097F]/.test(msg.text) ? 'hi' : undefined}>
                {msg.text}
              </div>
            </div>
          );
        }

        const actionName = msg.actionProposal?.action;
        const conf = msg.confirmation;
        const isReportConf = conf && conf.action === 'submit_daily_report';
        const isTaskConf =
          conf && (conf.action === 'create_task' || conf.action === 'update_task_status');
        const isPendingTasks = actionName === 'list_pending_tasks' && msg.result?.tasks;
        const isLeadership =
          (actionName === 'get_operations_summary' ||
            actionName === 'get_department_submission_status') &&
          msg.result;
        const isReportsList = actionName === 'list_daily_reports' && msg.result?.reports;

        return (
          <div key={msg.id} className="msg-row">
            <article className="msg-assistant" aria-label="Assistant response">
              <div className="msg-meta">
                <strong>School Operations Demo</strong>
                {msg.inference?.mode === 'deterministic' && (
                  <span className="badge badge-fixture">Rule-based</span>
                )}
                {msg.inference?.mode === 'model' && (
                  <span className="badge badge-ok">AI ({msg.inference.modelId || 'model'})</span>
                )}
                {msg.inference?.mode === 'test' && (
                  <span className="badge">Test mode</span>
                )}
                {msg.isFictionalPublic && (
                  <span className="badge badge-fixture">Fictional Demo Info</span>
                )}
                {msg.status === CHAT_STATES.PROCESSING && <span>Thinking...</span>}
              </div>

              {msg.text && (
                <p
                  className="msg-text"
                  lang={/[\u0900-\u097F]/.test(msg.text) ? 'hi' : undefined}
                >
                  {msg.text}
                </p>
              )}

              {msg.status === CHAT_STATES.INFERENCE_UNAVAILABLE && onOpenManualReport && (
                <div className="actions-row">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={onOpenManualReport}
                  >
                    Open Manual Report Form
                  </button>
                </div>
              )}

              {msg.error && msg.status !== CHAT_STATES.INFERENCE_UNAVAILABLE && (
                <div className="alert-box" role="alert">
                  {msg.error.message}
                  {msg.error.retryable && msg.originalText && onRetryMessage && (
                    <div className="actions-row">
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => onRetryMessage(msg.originalText, msg.clientRequestId)}
                      >
                        Try again
                      </button>
                    </div>
                  )}
                </div>
              )}

              {isReportConf && (
                <ReportDraftCard
                  confirmation={conf}
                  inferenceMode={msg.inference?.mode}
                  onApprove={onApproveConfirmation}
                  onCancel={onCancelConfirmation}
                  onRedraft={onRedraftReport}
                  onRefreshConfirmations={onRefreshConfirmations}
                />
              )}

              {isTaskConf && (
                <TaskConfirmationCard
                  confirmation={conf}
                  onApprove={onApproveConfirmation}
                  onCancel={onCancelConfirmation}
                />
              )}

              {isPendingTasks && (
                <PendingTasksCard
                  tasks={msg.result.tasks}
                  totalCount={msg.result.totalCount}
                  onRequestTaskStatus={onRequestTaskStatus}
                  onConfirmDecision={onConfirmTaskDecision}
                />
              )}

              {isLeadership && (
                <LeadershipSummaryCard
                  action={actionName}
                  result={msg.result}
                  sources={msg.sources}
                />
              )}

              {isReportsList && (
                <section className="card" aria-label="Daily reports">
                  <h3>Daily Reports ({msg.result.reports.length})</h3>
                  {msg.result.reports.length === 0 ? (
                    <p className="msg-text">No reports found in this date range.</p>
                  ) : (
                    <ul className="item-list">
                      {msg.result.reports.map((r, idx) => (
                        <li key={r.id} className="item-row">
                          <span className="badge badge-ok">{r.status}</span>
                          <span className="item-input">
                            {r.reportDate} · {r.department || r.departmentName || 'Department'}
                          </span>
                          <span className="brand-sub">Report #{idx + 1}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              )}

              {msg.sources && msg.sources.length > 0 && !isLeadership && (
                <div className="sources-list" aria-label="Sources">
                  {msg.sources.map((src, idx) =>
                    src.url ? (
                      <a
                        key={idx}
                        href={src.url}
                        target={src.url.startsWith('http') ? '_blank' : undefined}
                        rel={src.url.startsWith('http') ? 'noopener noreferrer' : undefined}
                        className="source-chip"
                      >
                        {src.title}
                      </a>
                    ) : (
                      <span key={idx} className="source-chip">
                        {src.title || `Reference #${idx + 1}`}
                      </span>
                    )
                  )}
                </div>
              )}

              {msg.suggestions && msg.suggestions.length > 0 && onSelectSuggestion && (
                <div className="actions-row" aria-label="Suggested follow-ups">
                  {msg.suggestions.map((s) => (
                    <button
                      key={s}
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => onSelectSuggestion(s)}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              )}
            </article>
          </div>
        );
      })}
    </div>
  );
}
