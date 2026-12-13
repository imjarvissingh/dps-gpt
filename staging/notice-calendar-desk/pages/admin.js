import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import Head from 'next/head';
import s from '../styles/admin.module.css';
import AdminGate from '../components/admin/AdminGate.js';
import StaffSection from '../components/admin/StaffSection.js';
import CatalogueSection from '../components/admin/CatalogueSection.js';
import HistorySection from '../components/admin/HistorySection.js';
import AccessSection from '../components/admin/AccessSection.js';
import AuditSection from '../components/admin/AuditSection.js';
import { ROLE_LABELS, coreApi, formatIst } from '../lib/core/client.js';

function ControlCentre({ ws, caps }) {
  const tenant = caps.singleTenant;
  const campuses = caps.campuses;
  const [cid, setCid] = useState(campuses[0]?.campusId ?? '');
  const campus = campuses.find(c => c.campusId === cid) ?? campuses[0];

  const canStaff =
    Boolean(campus) &&
    (caps.tCaps.has('tenant.assignments.manage') ||
      campus.cCaps.has('campus.read') ||
      campus.cCaps.has('dept.read'));
  const canManageStaff = caps.tCaps.has('tenant.assignments.manage');
  const canHistory = Boolean(campus) && (campus.cCaps.has('schedule.read') || campus.cCaps.has('campus.read'));
  const canAccess = caps.tCaps.has('tenant.grants.manage');
  const canAudit = caps.tCaps.has('tenant.audit.read');

  const tabs = useMemo(() => {
    const list = [{ id: 'overview', label: 'Overview' }];
    if (canStaff) list.push({ id: 'staff', label: 'Staff & Departments' });
    list.push({ id: 'catalogue', label: 'Schedules & Catalogue' });
    if (canHistory) list.push({ id: 'history', label: 'Config History' });
    if (canAccess) list.push({ id: 'access', label: 'Access Management' });
    if (canAudit) list.push({ id: 'audit', label: 'Audit History' });
    return list;
  }, [canStaff, canHistory, canAccess, canAudit]);

  const [tab, setTab] = useState('overview');
  const tabId = useId();
  const [announcement, setAnnouncement] = useState('');

  const [registry, setRegistry] = useState([]);
  const [assignments, setAssignments] = useState([]);
  const [overview, setOverview] = useState(null);
  const [grants, setGrants] = useState(null);
  const [auditEvents, setAuditEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const refreshAssignments = useCallback(
    async (includeEnded = false) => {
      if (!canStaff || !campus) return;
      const res = await coreApi.read('list_assignments', { campusId: campus.campusId, includeEnded });
      setAssignments(res.assignments ?? []);
    },
    [canStaff, campus]
  );

  const refreshOverview = useCallback(async () => {
    if (!canHistory || !campus) return;
    const ov = await coreApi.attOverview(campus.campusId);
    setOverview(ov);
  }, [canHistory, campus]);

  const refreshGrants = useCallback(async () => {
    if (!canAccess) return;
    const g = await coreApi.read('list_grants', { tenantId: tenant.tenantId });
    setGrants(g);
  }, [canAccess, tenant.tenantId]);

  const refreshAudit = useCallback(async () => {
    if (!canAudit) return;
    const a = await coreApi.read('audit_history', { tenantId: tenant.tenantId, limit: 100 });
    setAuditEvents(a.events ?? []);
  }, [canAudit, tenant.tenantId]);

  useEffect(() => {
    if (!tabs.some(t => t.id === tab)) setTab(tabs[0].id);
  }, [tabs, tab]);

  useEffect(() => {
    let active = true;
    async function loadAll() {
      setLoading(true);
      setError('');
      try {
        const tasks = [coreApi.read('config_registry').then(r => active && setRegistry(r.settings ?? []))];
        if (canStaff && campus) tasks.push(refreshAssignments(false));
        if (canHistory && campus) tasks.push(refreshOverview());
        if (canAccess) tasks.push(refreshGrants());
        if (canAudit) tasks.push(refreshAudit());
        await Promise.all(tasks);
      } catch (err) {
        if (active) setError(err.message);
      } finally {
        if (active) setLoading(false);
      }
    }
    loadAll();
    return () => { active = false; };
  }, [campus, canStaff, canHistory, canAccess, canAudit, refreshAssignments, refreshOverview, refreshGrants, refreshAudit]);

  useEffect(() => {
    if (tab === 'audit' && canAudit) refreshAudit().catch(() => {});
  }, [tab, canAudit, refreshAudit]);

  function onTabKeyDown(e) {
    const idx = tabs.findIndex(t => t.id === tab);
    let next = -1;
    if (e.key === 'ArrowRight') next = (idx + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') next = (idx + tabs.length - 1) % tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    if (next >= 0) {
      e.preventDefault();
      const target = tabs[next].id;
      setTab(target);
      document.getElementById(tabId + target)?.focus();
    }
  }

  const allRoles = [
    ...(tenant.roles ?? []),
    ...(campus?.roles ?? [])
  ].map(r => ROLE_LABELS[r] ?? r);

  const implementedCount = registry.filter(x => x.status === 'implemented').length;
  const activeAssignmentCount = assignments.filter(a => !a.effectiveTo).length;
  const policyUnconfigured =
    canHistory && overview && (overview.policy?.versions?.length ?? 0) === 0;

  return (
    <>
      <div aria-live="polite" className={s.srOnly}>
        {announcement}
      </div>

      <section className={s.contextBar} aria-label="Institutional context">
        <div>
          <strong>{tenant.name}</strong>
          {campus && (
            <>
              {' · '}
              {campuses.length > 1 ? (
                <label htmlFor="admin-campus-select">
                  Campus{' '}
                  <select id="admin-campus-select" value={campus.campusId} onChange={e => setCid(e.target.value)}>
                    {campuses.map(c => (
                      <option key={c.campusId} value={c.campusId}>{c.name}</option>
                    ))}
                  </select>
                </label>
              ) : (
                <span>{campus.name}</span>
              )}
            </>
          )}
          <div className={s.muted}>
            Roles: {allRoles.length ? [...new Set(allRoles)].join(', ') : 'Authorized viewer'}
          </div>
        </div>
        <div className={s.actions}>
          {ws?.modules?.attendance?.includes('employee') && (
            <a href="/attendance" className={`${s.btn} ${s.btnSecondary}`}>
              My Attendance
            </a>
          )}
          {(campus?.cCaps.has('schedule.read') || campus?.cCaps.has('campus.read') || campus?.cCaps.has('dept.read')) && (
            <a href="/hr-attendance" className={`${s.btn} ${s.btnSecondary}`}>
              HR Attendance
            </a>
          )}
        </div>
      </section>

      <div className={s.tabs} role="tablist" aria-label="Control Centre sections" onKeyDown={onTabKeyDown}>
        {tabs.map(t => (
          <button
            key={t.id}
            id={tabId + t.id}
            type="button"
            role="tab"
            className={s.tab}
            aria-selected={tab === t.id}
            aria-controls={tabId + 'panel'}
            tabIndex={tab === t.id ? 0 : -1}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error && (
        <div className={s.alert} role="alert">
          {error}
        </div>
      )}

      <div id={tabId + 'panel'} role="tabpanel" aria-labelledby={tabId + tab}>
        {loading && tab === 'overview' && <p role="status">Loading institutional records…</p>}

        {tab === 'overview' && !loading && (
          <div className={s.form}>
            {policyUnconfigured && (
              <div className={`${s.alert} ${s.alertWarn}`} role="note">
                Attendance policy thresholds are not configured yet on {campus.name}. Dependent checks remain paused until configured in HR Attendance.
              </div>
            )}

            <section className={s.card} aria-labelledby="overview-heading">
              <h2 id="overview-heading">Administration Overview</h2>
              <div className={s.grid}>
                <div className={s.stat}>
                  <div className={s.statLabel}>Configuration Catalogue</div>
                  <div className={s.statValue}>{implementedCount} / {registry.length}</div>
                  <div className={s.muted}>Available settings in this release</div>
                </div>
                {canStaff && (
                  <div className={s.stat}>
                    <div className={s.statLabel}>Active Staff Assignments</div>
                    <div className={s.statValue}>{activeAssignmentCount}</div>
                    <div className={s.muted}>Bounded campus assignment list</div>
                  </div>
                )}
                {canAccess && grants && (
                  <div className={s.stat}>
                    <div className={s.statLabel}>Active Campus Grants</div>
                    <div className={s.statValue}>{(grants.attendanceGrants ?? []).filter(g => g.active).length}</div>
                    <div className={s.muted}>Bounded synthetic role grants</div>
                  </div>
                )}
                {canAudit && (
                  <div className={s.stat}>
                    <div className={s.statLabel}>Recent Audit Events</div>
                    <div className={s.statValue}>{auditEvents.length}</div>
                    <div className={s.muted}>Latest bounded log entries</div>
                  </div>
                )}
              </div>

              <div className={s.actions} style={{ marginTop: '1rem' }}>
                {canStaff && (
                  <button type="button" className={s.btn} onClick={() => setTab('staff')}>
                    Manage staff &amp; assignments
                  </button>
                )}
                <button type="button" className={`${s.btn} ${s.btnSecondary}`} onClick={() => setTab('catalogue')}>
                  View configuration catalogue
                </button>
                {canHistory && (
                  <button type="button" className={`${s.btn} ${s.btnSecondary}`} onClick={() => setTab('history')}>
                    Review configuration history
                  </button>
                )}
              </div>
            </section>

            {canAudit && auditEvents.length > 0 && (
              <section className={s.card} aria-labelledby="recent-changes-heading">
                <h3 id="recent-changes-heading">Latest Audit Activity</h3>
                <ul className={s.muted}>
                  {auditEvents.slice(0, 5).map((ev, i) => (
                    <li key={`${ev.at}-${i}`}>
                      <code>{ev.action}</code> ({ev.outcome}) · {formatIst(ev.at)}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}

        {tab === 'staff' && canStaff && campus && (
          <StaffSection
            campus={campus}
            canManage={canManageStaff}
            overview={overview}
            assignments={assignments}
            onRefresh={refreshAssignments}
            announce={setAnnouncement}
          />
        )}

        {tab === 'catalogue' && campus && (
          <CatalogueSection campus={campus} registry={registry} />
        )}

        {tab === 'history' && canHistory && campus && (
          <HistorySection
            campus={campus}
            overview={overview}
            onRefreshOverview={refreshOverview}
            announce={setAnnouncement}
          />
        )}

        {tab === 'access' && canAccess && campus && (
          <AccessSection
            campus={campus}
            grants={grants}
            onRefresh={refreshGrants}
            announce={setAnnouncement}
          />
        )}

        {tab === 'audit' && canAudit && (
          <AuditSection events={auditEvents} onRefresh={refreshAudit} />
        )}
      </div>
    </>
  );
}

export default function AdminPage() {
  return (
    <>
      <Head>
        <title>DPS Control Centre · Administration (Synthetic)</title>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="robots" content="noindex" />
      </Head>
      <AdminGate>{({ ws, caps }) => <ControlCentre ws={ws} caps={caps} />}</AdminGate>
    </>
  );
}
