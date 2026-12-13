import React from 'react';
import s from '../../styles/admin.module.css';
import { REGISTRY_STATUS_LABELS } from '../../lib/core/client.js';

export default function CatalogueSection({ campus, registry }) {
  const canSchedules = campus.cCaps.has('schedule.read');
  const canPolicy = campus.cCaps.has('campus.read') || canSchedules;

  return (
    <div className={s.form}>
      <section className={s.card} aria-labelledby="shortcuts-heading">
        <h2 id="shortcuts-heading">Schedules, Attendance Rules &amp; School Calendar</h2>
        <p className={s.muted}>
          Schedule editing, policy threshold updates, and holiday creation live in the HR Attendance workspace to avoid duplicate configuration screens.
          Holiday removal is deferred pending a versioned domain extension.
        </p>
        <div className={s.actions}>
          {(canSchedules || canPolicy) ? (
            <>
              <a href="/hr-attendance?tab=schedules" className={s.btn}>
                Change working hours (HR Attendance)
              </a>
              <a href="/hr-attendance?tab=policy" className={`${s.btn} ${s.btnSecondary}`}>
                Attendance rules
              </a>
              <a href="/hr-attendance?tab=calendar" className={`${s.btn} ${s.btnSecondary}`}>School calendar</a>
            </>
          ) : (
            <p className={s.muted}>
              Your account does not hold schedule or policy editing capabilities on this campus.
            </p>
          )}
        </div>
      </section>

      <section className={s.card} aria-labelledby="catalogue-heading">
        <h2 id="catalogue-heading">Institutional Configuration Catalogue</h2>
        <p className={s.muted}>
          Authoritative registry from <code>config_registry</code> ({registry.length} settings). Engineering-only and contract-only items are read-only.
        </p>
        <div className={s.tableWrap}>
          <table className={s.table}>
            <thead>
              <tr>
                <th scope="col">Setting</th>
                <th scope="col">Category &amp; Scope</th>
                <th scope="col">Status</th>
                <th scope="col">Governance &amp; Destination</th>
              </tr>
            </thead>
            <tbody>
              {registry.map(item => {
                const badgeClass =
                  item.status === 'implemented' ? s.badgeOk : item.status === 'contract_only' ? s.badgeWarn : '';
                return (
                  <tr key={item.setting_id}>
                    <td>
                      <strong><code>{item.setting_id}</code></strong>
                      {item.notes && <div className={s.muted}>{item.notes}</div>}
                    </td>
                    <td>{item.category} · {item.scope}</td>
                    <td>
                      <span className={`${s.badge} ${badgeClass}`}>
                        {REGISTRY_STATUS_LABELS[item.status] ?? item.status}
                      </span>
                    </td>
                    <td>
                      <div>{item.approval} · {item.effective_dating}</div>
                      {item.endpoint && <div className={s.muted}><code>{item.endpoint}</code></div>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
