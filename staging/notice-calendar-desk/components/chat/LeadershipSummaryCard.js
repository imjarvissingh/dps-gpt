import React from 'react';

function dayCountInclusive(from, to) {
  if (!from || !to) return 1;
  const a = new Date(`${from}T00:00:00Z`);
  const b = new Date(`${to}T00:00:00Z`);
  const diff = Math.round((b - a) / 86400000) + 1;
  return Number.isFinite(diff) && diff >= 1 ? diff : 1;
}

export default function LeadershipSummaryCard({ action, result, sources = [] }) {
  if (!result) return null;

  // Case 1: get_department_submission_status
  if (action === 'get_department_submission_status' || Array.isArray(result.departments)) {
    const depts = result.departments || [];
    const submittedCount = depts.filter((d) => d.submitted).length;
    const pct = depts.length > 0 ? Math.round((submittedCount / depts.length) * 100) : 0;

    return (
      <section className="card" aria-label="Department submission status">
        <h3>Department Submission Status ({result.reportDate})</h3>
        <div>
          <label htmlFor={`dept-cov-${result.reportDate}`} className="brand-sub">
            Submitted: {submittedCount} of {depts.length} departments ({pct}%)
          </label>
          <progress id={`dept-cov-${result.reportDate}`} className="progress-native" value={pct} max={100} />
        </div>
        <ul className="item-list">
          {depts.map((d) => (
            <li key={d.id} className="item-row">
              <span className={`badge ${d.submitted ? 'badge-ok' : 'badge-err'}`}>
                {d.submitted ? 'Submitted' : 'Missing'}
              </span>
              <span className="item-input">{d.name}</span>
              {Array.isArray(d.reports) && d.reports.length > 0 && (
                <span className="brand-sub">Report saved</span>
              )}
            </li>
          ))}
        </ul>
      </section>
    );
  }

  // Case 2: get_operations_summary
  const counts = result.counts || {};
  const isSingleDay = !result.from || !result.to || result.from === result.to;
  const days = dayCountInclusive(result.from, result.to);
  // A coverage percentage needs an authoritative count of expected submissions. For one day that is
  // "every department that reports daily". Across several days the data holds no working-day calendar
  // (weekends, holidays), so a denominator of departments x calendar days would be invented: show the
  // factual received/missing counts instead and say why there is no percentage.
  const expectedSlots = isSingleDay ? (counts.departments || 0) : 0;
  const submittedSlots = Math.max(0, expectedSlots - (counts.missingReports || 0));
  const pct = expectedSlots > 0 ? Math.min(100, Math.round((submittedSlots / expectedSlots) * 100)) : 0;

  const completedList = Array.isArray(result.completed) ? result.completed : [];
  const openTasksList = Array.isArray(result.openTasks) ? result.openTasks : [];

  return (
    <section className="card" aria-label="School operations summary">
      <h3>
        Operations Summary ({isSingleDay ? result.from : `${result.from} to ${result.to}`})
      </h3>

      {result.truncated && (
        <div className="alert-box is-warn" role="status">
          Showing the most recent items only; additional records exist for this date range.
        </div>
      )}

      <div className="metrics-grid">
        <div className="metric-tile">
          <div className="metric-value">{counts.reports ?? 0}</div>
          <div className="metric-label">Reports submitted</div>
        </div>
        <div className="metric-tile">
          <div className="metric-value">{counts.missingReports ?? 0}</div>
          <div className="metric-label">
            {isSingleDay ? 'Reports outstanding' : 'Department-days without a report'}
          </div>
        </div>
        <div className="metric-tile">
          <div className="metric-value">{counts.completedItems ?? 0}</div>
          <div className="metric-label">Completed activities</div>
        </div>
        <div className="metric-tile">
          <div className="metric-value">{counts.openTasks ?? 0}</div>
          <div className="metric-label">Open tasks</div>
        </div>
      </div>

      {expectedSlots > 0 && (
        <div>
          <label htmlFor={`ops-cov-${result.from}`} className="brand-sub">
            {`Department reporting coverage (${pct}%)`}
          </label>
          <progress id={`ops-cov-${result.from}`} className="progress-native" value={pct} max={100} />
        </div>
      )}
      {!isSingleDay && (
        <p className="brand-sub" data-testid="range-note">
          {`Dates covered: ${result.from} to ${result.to} (${days} calendar days). Counts are factual: ${counts.reports ?? 0} report(s) received and ${counts.missingReports ?? 0} department-day(s) with no report. No coverage percentage is shown because school working days and holidays are not recorded, so weekends and holidays are counted as days without a report.`}
        </p>
      )}

      {completedList.length > 0 && (
        <div>
          <strong>Completed activities ({completedList.length})</strong>
          <ul className="item-list">
            {completedList.map((item, idx) => (
              <li key={idx} className="item-row">
                <span className="badge badge-ok">Done</span>
                <span className="item-input">{item.text}</span>
                <span className="brand-sub">
                  {item.department || ''}
                  {item.reportDate ? ` · ${item.reportDate}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {openTasksList.length > 0 && (
        <div>
          <strong>Open tasks ({openTasksList.length})</strong>
          <ul className="item-list">
            {openTasksList.map((t, idx) => (
              <li key={t.id || idx} className="item-row">
                <span className="badge badge-fixture">
                  {String(t.status || 'pending').replace('_', ' ')}
                </span>
                <span className="item-input">{t.title}</span>
                <span className="brand-sub">
                  {t.department || ''}
                  {t.dueDate ? ` · Due ${t.dueDate}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {Array.isArray(result.missing) && result.missing.length > 0 && (
        <div>
          <strong>Missing department reports</strong>
          <ul className="item-list">
            {result.missing.map((m, idx) => (
              <li key={`${m.departmentId}-${idx}`} className="item-row">
                <span className="badge badge-err">Missing</span>
                <span className="item-input">{m.name}</span>
                <span className="brand-sub">{m.date}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {sources.length > 0 && (
        <div>
          <strong>Record references</strong>
          <div className="sources-list">
            {sources.map((ref, idx) => (
              <span key={`${ref.id}-${idx}`} className="source-chip">
                {ref.recordType === 'daily_report' || ref.recordType === 'report'
                  ? `Report #${idx + 1}`
                  : ref.recordType === 'task'
                    ? `Task #${idx + 1}`
                    : `Reference #${idx + 1}`}
              </span>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
