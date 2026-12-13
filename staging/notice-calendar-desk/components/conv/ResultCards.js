import { hhmm } from '../att/api.js';
import s from '../../styles/att.module.css';
import c from '../../styles/conv.module.css';
import {
  filterSafeLinks,
  isSafeNavHref,
  safeDayList,
  safeHoursText,
  safeLongDate
} from './viewModel.mjs';

const OUTCOME_LABELS = {
  resolved: 'Scheduled',
  no_schedule: 'No schedule configured',
  conflict: 'Schedule conflict',
  not_assigned: 'Not assigned'
};

const LEVEL_LABELS = {
  override: 'One-time override',
  event: 'Special event duty',
  employee: 'Personal schedule',
  department: 'Department schedule',
  default: 'Campus default schedule'
};

function SafeLinks({ links }) {
  const safe = filterSafeLinks(links);
  if (!safe.length) return null;
  return (
    <div className={c.linkRow}>
      {safe.map(link => (
        <a key={link.href + ':' + link.label} href={link.href} className={s.linkbtn}>
          {link.label}
        </a>
      ))}
    </div>
  );
}

export function InfoSummaryCard({ id, headingRef, message, links }) {
  return (
    <section className={c.resultCard} aria-labelledby={id}>
      <h3 id={id} ref={headingRef} tabIndex={-1} className={c.cardHeading}>
        Assistant response
      </h3>
      <p className={c.messageText}>{message}</p>
      <SafeLinks links={links} />
    </section>
  );
}

export function ClarificationCard({ id, headingRef, message, links }) {
  return (
    <section className={`${c.resultCard} ${c.clarificationCard}`} aria-labelledby={id}>
      <h3 id={id} ref={headingRef} tabIndex={-1} className={c.cardHeading}>
        More details needed
      </h3>
      <p className={c.messageText}>{message}</p>
      <SafeLinks links={links} />
    </section>
  );
}

export function NavigationCard({ id, headingRef, message, result, links }) {
  const safeHref = isSafeNavHref(result?.href) ? result.href : null;
  return (
    <section className={c.resultCard} aria-labelledby={id}>
      <h3 id={id} ref={headingRef} tabIndex={-1} className={c.cardHeading}>
        Workspace link
      </h3>
      {message && <p className={c.messageText}>{message}</p>}
      {safeHref ? (
        <div className={c.linkRow}>
          <a href={safeHref} className={`${s.linkbtn} ${s.primary}`}>
            Open {result.label}
          </a>
        </div>
      ) : (
        <p className={s.warn}>Workspace link unavailable.</p>
      )}
      <SafeLinks links={links?.filter(l => l.href !== safeHref)} />
    </section>
  );
}

export function OwnScheduleCard({ id, headingRef, message, result, links }) {
  const dateLabel = safeLongDate(result?.date);
  const outcomeLabel = OUTCOME_LABELS[result?.outcome] ?? 'Unavailable';
  const levelLabel = result?.level ? (LEVEL_LABELS[result.level] ?? result.level) : null;
  const hours = result?.dayKind
    ? safeHoursText({ dayKind: result.dayKind, shifts: result.shifts ?? [] })
    : 'Unavailable';

  return (
    <section className={c.resultCard} aria-labelledby={id}>
      <h3 id={id} ref={headingRef} tabIndex={-1} className={c.cardHeading}>
        Your schedule — {dateLabel}
      </h3>
      {message && <p className={c.messageText}>{message}</p>}
      <dl className={s.kv}>
        <dt>Date</dt>
        <dd>{dateLabel}</dd>
        <dt>Status</dt>
        <dd>{outcomeLabel}</dd>
        {result?.outcome === 'resolved' && (
          <>
            <dt>Hours</dt>
            <dd>{hours}</dd>
          </>
        )}
        {levelLabel && (
          <>
            <dt>Source</dt>
            <dd>{levelLabel}</dd>
          </>
        )}
        {result?.holiday?.name && (
          <>
            <dt>Holiday</dt>
            <dd>{result.holiday.name}</dd>
          </>
        )}
      </dl>
      <SafeLinks links={links} />
    </section>
  );
}

export function DepartmentScheduleCard({ id, headingRef, message, result, links }) {
  const campusName = result?.campus?.name ?? 'Campus';
  const departments = Array.isArray(result?.departments) ? result.departments : [];

  return (
    <section className={c.resultCard} aria-labelledby={id}>
      <h3 id={id} ref={headingRef} tabIndex={-1} className={c.cardHeading}>
        Department schedules — {campusName}
      </h3>
      {message && <p className={c.messageText}>{message}</p>}
      <p className={s.muted}>As of {safeLongDate(result?.today)}</p>
      {departments.length === 0 ? (
        <p className={s.empty}>No department schedules found for this view.</p>
      ) : (
        <ul className={c.deptList}>
          {departments.map(dept => (
            <li key={dept.id} className={c.deptItem}>
              <div className={c.deptHeader}>
                <strong>{dept.name}</strong>
                {typeof dept.employeeCount === 'number' && (
                  <span className={s.chip}>{dept.employeeCount} staff</span>
                )}
              </div>
              {dept.current ? (
                <dl className={s.kv}>
                  <dt>Current hours</dt>
                  <dd>{safeHoursText(dept.current)}</dd>
                  <dt>Working days</dt>
                  <dd>{safeDayList(dept.current.weekdays)}</dd>
                  <dt>Effective from</dt>
                  <dd>{safeLongDate(dept.current.effectiveFrom)} (v{dept.current.versionNo})</dd>
                </dl>
              ) : (
                <p className={s.muted}>No active department schedule.</p>
              )}
              {Array.isArray(dept.upcoming) && dept.upcoming.length > 0 && (
                <div className={c.upcomingBox}>
                  <p className={c.upcomingTitle}>Upcoming changes</p>
                  <ul className={c.upcomingList}>
                    {dept.upcoming.map(up => (
                      <li key={up.versionId}>
                        v{up.versionNo} from {safeLongDate(up.effectiveFrom)}: {safeHoursText(up)} ({safeDayList(up.weekdays)})
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <SafeLinks links={links} />
    </section>
  );
}

export function ScheduleHistoryCard({ id, headingRef, message, result, links }) {
  const deptName = result?.department?.name ?? 'Department';
  const versions = Array.isArray(result?.versions)
    ? [...result.versions].sort((a, b) => (b.versionNo ?? 0) - (a.versionNo ?? 0))
    : [];

  return (
    <section className={c.resultCard} aria-labelledby={id}>
      <h3 id={id} ref={headingRef} tabIndex={-1} className={c.cardHeading}>
        Schedule history — {deptName}
      </h3>
      {message && <p className={c.messageText}>{message}</p>}
      {versions.length === 0 ? (
        <p className={s.empty}>No schedule versions recorded.</p>
      ) : (
        <ol className={c.historyList}>
          {versions.map(ver => (
            <li key={ver.versionId} className={c.historyItem}>
              <div className={c.historyHeader}>
                <strong>Version {ver.versionNo}</strong>
                {ver.createdAt && <span className={s.muted}>Recorded {hhmm(ver.createdAt)} IST</span>}
              </div>
              <dl className={s.kv}>
                <dt>Hours</dt>
                <dd>{safeHoursText(ver)}</dd>
                <dt>Working days</dt>
                <dd>{safeDayList(ver.weekdays)}</dd>
                <dt>Effective</dt>
                <dd>
                  {safeLongDate(ver.effectiveFrom)}
                  {ver.effectiveTo ? ` to ${safeLongDate(ver.effectiveTo)}` : ' onwards'}
                </dd>
              </dl>
            </li>
          ))}
        </ol>
      )}
      <SafeLinks links={links} />
    </section>
  );
}

export function ErrorEnvelopeCard({ id, headingRef, error, onRetry }) {
  const code = error?.code ?? 'service_unavailable';
  const showNothingPublished = code === 'conflict' || code === 'confirmation_expired' || code === 'forbidden';
  return (
    <section className={`${c.resultCard} ${s.error}`} role="alert" aria-labelledby={id}>
      <h3 id={id} ref={headingRef} tabIndex={-1} className={c.cardHeading}>
        Request could not be completed
      </h3>
      <p className={c.messageText}>{error?.message ?? 'The request failed. Please try again.'}</p>
      {showNothingPublished && <p className={c.metaLine}>Nothing was published.</p>}
      {error?.retryable && typeof onRetry === 'function' && (
        <div className={c.actionsRow}>
          <button type="button" onClick={onRetry}>
            Try again
          </button>
        </div>
      )}
    </section>
  );
}
