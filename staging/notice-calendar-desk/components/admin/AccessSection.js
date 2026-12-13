import React, { useState } from 'react';
import s from '../../styles/admin.module.css';
import { KNOWN_DEPARTMENT_NAMES, ROLE_LABELS, coreApi, newId } from '../../lib/core/client.js';

const GRANTABLE = ['dept_reviewer', 'hr_reviewer', 'schedule_admin', 'leadership_reviewer'];

export default function AccessSection({ campus, grants, onRefresh, announce }) {
  const [role, setRole] = useState('hr_reviewer');
  const [departmentId, setDepartmentId] = useState('');
  const [uid, setUid] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [expiresOn, setExpiresOn] = useState('');

  const [pendingGrant, setPendingGrant] = useState(null);
  const [pendingRevoke, setPendingRevoke] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const departments = Object.entries(KNOWN_DEPARTMENT_NAMES).map(([id, name]) => ({ id, name }));

  function prepareGrant(e) {
    e.preventDefault();
    setError('');
    setNotice('');
    if (!uid.trim() || !displayName.trim()) {
      setError('Enter the synthetic user UUID and display name.');
      return;
    }
    if (role === 'dept_reviewer' && !departmentId) {
      setError('Department Reviewer requires a department.');
      return;
    }
    setPendingGrant({
      campusId: campus.campusId,
      role,
      ...(role === 'dept_reviewer' && { departmentId }),
      uid: uid.trim(),
      displayName: displayName.trim(),
      ...(expiresOn && { expiresOn })
    });
  }

  async function confirmGrant() {
    if (!pendingGrant || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await coreApi.write('grant_role', pendingGrant, newId());
      setNotice(`Granted ${ROLE_LABELS[pendingGrant.role] ?? pendingGrant.role} (${res.grant?.grantId ?? 'saved'}).`);
      announce('Synthetic role grant recorded.');
      setPendingGrant(null);
      setUid('');
      setDisplayName('');
      setExpiresOn('');
      await onRefresh();
    } catch (err) {
      setError(err.message);
      announce(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function confirmRevoke() {
    if (!pendingRevoke || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await coreApi.write('revoke_grant', { grantId: pendingRevoke.grantId }, newId());
      setNotice(`Revoked ${ROLE_LABELS[pendingRevoke.role] ?? pendingRevoke.role} for ${pendingRevoke.displayName}.`);
      announce('Synthetic role grant revoked.');
      setPendingRevoke(null);
      await onRefresh();
    } catch (err) {
      setError(err.message);
      announce(err.message);
    } finally {
      setBusy(false);
    }
  }

  const attendanceGrants = grants?.attendanceGrants ?? [];
  const tenantGrants = grants?.tenantGrants ?? [];

  return (
    <div className={s.form}>
      <section className={s.card} aria-labelledby="access-heading">
        <h2 id="access-heading">Synthetic Access &amp; Role Management</h2>
        <p className={s.muted}>
          Only fixed campus attendance roles (<code>dept_reviewer</code>, <code>hr_reviewer</code>, <code>schedule_admin</code>,{' '}
          <code>leadership_reviewer</code>) may be granted within your institution. Self-granting, cross-tenant grants, and{' '}
          <code>institution_admin</code> / <code>product_admin</code> grants are blocked by the server.
        </p>

        {error && (
          <div className={s.alert} role="alert">
            {error}
          </div>
        )}
        {notice && (
          <div className={`${s.alert} ${s.alertOk}`} role="status">
            {notice}
          </div>
        )}

        {pendingGrant && (
          <div className={s.confirmBox} role="region" aria-labelledby="confirm-grant-title">
            <h3 id="confirm-grant-title">Confirm Synthetic Role Grant</h3>
            <p>
              Grant <strong>{ROLE_LABELS[pendingGrant.role] ?? pendingGrant.role}</strong> to{' '}
              <strong>{pendingGrant.displayName}</strong> (<code>{pendingGrant.uid}</code>) on{' '}
              <strong>{campus.name}</strong>
              {pendingGrant.departmentId ? ` (${KNOWN_DEPARTMENT_NAMES[pendingGrant.departmentId] ?? pendingGrant.departmentId})` : ''}.
            </p>
            <div className={s.actions}>
              <button type="button" className={s.btn} onClick={confirmGrant} disabled={busy}>
                {busy ? 'Granting…' : 'Confirm grant'}
              </button>
              <button type="button" className={`${s.btn} ${s.btnSecondary}`} onClick={() => setPendingGrant(null)} disabled={busy}>
                Cancel
              </button>
            </div>
          </div>
        )}

        {pendingRevoke && (
          <div className={s.confirmBox} role="region" aria-labelledby="confirm-revoke-title">
            <h3 id="confirm-revoke-title">Confirm Role Revocation</h3>
            <p>
              Revoke <strong>{ROLE_LABELS[pendingRevoke.role] ?? pendingRevoke.role}</strong> from{' '}
              <strong>{pendingRevoke.displayName}</strong>? Their next request requiring this grant will be denied.
            </p>
            <div className={s.actions}>
              <button type="button" className={`${s.btn} ${s.btnDanger}`} onClick={confirmRevoke} disabled={busy}>
                {busy ? 'Revoking…' : 'Confirm revocation'}
              </button>
              <button type="button" className={`${s.btn} ${s.btnSecondary}`} onClick={() => setPendingRevoke(null)} disabled={busy}>
                Cancel
              </button>
            </div>
          </div>
        )}

        <h3>Campus Role Grants ({attendanceGrants.length})</h3>
        <div className={s.tableWrap}>
          <table className={s.table}>
            <thead>
              <tr>
                <th scope="col">Synthetic User</th>
                <th scope="col">Role</th>
                <th scope="col">Department</th>
                <th scope="col">Status</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>
              {attendanceGrants.map(g => (
                <tr key={g.grantId}>
                  <td>
                    <div>{g.displayName}</div>
                    <div className={s.muted}><code>{g.uid}</code></div>
                  </td>
                  <td>{ROLE_LABELS[g.role] ?? g.role}</td>
                  <td>{g.departmentId ? KNOWN_DEPARTMENT_NAMES[g.departmentId] ?? g.departmentId : 'Campus-wide'}</td>
                  <td>
                    <span className={`${s.badge} ${g.active ? s.badgeOk : ''}`}>
                      {g.active ? 'Active' : 'Revoked'}
                    </span>
                    {g.expiresOn && <div className={s.muted}>Expires {g.expiresOn}</div>}
                  </td>
                  <td>
                    {g.active && g.role !== 'product_admin' ? (
                      <button
                        type="button"
                        className={`${s.btn} ${s.btnDanger}`}
                        onClick={() => { setPendingRevoke(g); setPendingGrant(null); }}
                        disabled={busy}
                      >
                        Revoke
                      </button>
                    ) : (
                      <span className={s.muted}>—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <h3 style={{ marginTop: '1rem' }}>Institution-Level Grants ({tenantGrants.length}, read-only)</h3>
        <div className={s.tableWrap}>
          <table className={s.table}>
            <thead>
              <tr>
                <th scope="col">User</th>
                <th scope="col">Role</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {tenantGrants.map(g => (
                <tr key={g.grantId}>
                  <td>{g.displayName}</td>
                  <td>{ROLE_LABELS[g.role] ?? g.role}</td>
                  <td><span className={`${s.badge} ${g.active ? s.badgeOk : ''}`}>{g.active ? 'Active' : 'Inactive'}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className={s.card} aria-labelledby="grant-form-heading">
        <h3 id="grant-form-heading">Grant Bounded Campus Role</h3>
        <form className={s.form} onSubmit={prepareGrant}>
          <div className={s.grid}>
            <div className={s.field}>
              <label htmlFor="grant-role">Role</label>
              <select id="grant-role" className={s.input} value={role} onChange={e => setRole(e.target.value)}>
                {GRANTABLE.map(r => (
                  <option key={r} value={r}>{ROLE_LABELS[r] ?? r}</option>
                ))}
              </select>
            </div>
            {role === 'dept_reviewer' && (
              <div className={s.field}>
                <label htmlFor="grant-dept">Department</label>
                <select id="grant-dept" className={s.input} value={departmentId} onChange={e => setDepartmentId(e.target.value)} required>
                  <option value="">Select department…</option>
                  {departments.map(d => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
                </select>
              </div>
            )}
            <div className={s.field}>
              <label htmlFor="grant-uid">Synthetic Account UUID</label>
              <input id="grant-uid" className={s.input} value={uid} onChange={e => setUid(e.target.value)} placeholder="a0000000-0000-4000-8000-000000000007" required />
            </div>
            <div className={s.field}>
              <label htmlFor="grant-name">Display Name</label>
              <input id="grant-name" className={s.input} value={displayName} onChange={e => setDisplayName(e.target.value)} placeholder="Sample Teacher (fictional)" maxLength={80} required />
            </div>
            <div className={s.field}>
              <label htmlFor="grant-expires">Expires On (optional)</label>
              <input id="grant-expires" type="date" className={s.input} value={expiresOn} onChange={e => setExpiresOn(e.target.value)} />
            </div>
          </div>
          <div className={s.actions}>
            <button type="submit" className={s.btn} disabled={busy}>
              Review role grant
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
