import React, { useCallback, useEffect, useState } from 'react';
import s from '../../styles/admin.module.css';
import { SYNTHETIC_BANNER, adminCapsOf, coreApi, setAdminExpired } from '../../lib/core/client.js';
import AppShell from '../app/AppShell.js';

export default function AdminGate({ children }) {
  const [phase, setPhase] = useState('loading'); // loading | out | in | unavailable
  const [user, setUser] = useState(null);
  const [ws, setWs] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const clear = useCallback(() => {
    setUser(null);
    setWs(null);
    setPhase('out');
  }, []);

  const enter = useCallback(async u => {
    setUser(u);
    const w = await coreApi.workspace();
    setWs(w);
    setPhase('in');
  }, []);

  useEffect(() => {
    setAdminExpired(() => {
      setError('Your session ended. Please sign in again.');
      clear();
    });
    coreApi.auth
      .me()
      .then(r => (r.authenticated ? enter(r.user) : setPhase('out')))
      .catch(() => setPhase('unavailable'));
  }, [enter, clear]);

  async function handleLogin(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    const f = new FormData(e.currentTarget);
    try {
      const r = await coreApi.auth.login(String(f.get('email') ?? ''), String(f.get('password') ?? ''));
      e.currentTarget?.reset?.();
      await enter(r.user);
    } catch (err) {
      setError(err.message);
      setPhase('out');
    } finally {
      setBusy(false);
    }
  }

  async function handleLogout() {
    if (busy) return;
    setBusy(true);
    try {
      await coreApi.auth.logout();
      clear();
      setError('');
    } catch (err) {
      if (err.status === 401) {
        clear();
        setError('');
        return;
      }
      setUser(null);
      setWs(null);
      setPhase('out');
      setError('Sign-out could not be confirmed; you may still be signed in on this device. Try signing out again.');
    } finally {
      setBusy(false);
    }
  }

  const caps = ws ? adminCapsOf(ws) : null;

  return (
    <div className={s.page}>
      {phase === 'in' && <AppShell ws={ws} current="/admin" onSignOut={handleLogout} />}
      <p className={s.banner} role="note">
        {SYNTHETIC_BANNER}
      </p>

      <header className={s.header}>
        <div className={s.headerInner}>
          <div className={s.headerTop}>
            <div>
              <p className={s.headerSub}>School Operations Demo · Institutional Administration</p>
              <h1>DPS Control Centre · प्रशासन केंद्र</h1>
            </div>
            {phase === 'in' && <div className={s.who}><span>{user?.displayName ?? 'Signed in'}</span></div>}
          </div>
        </div>
      </header>

      <main id="main" className={s.main}>
        {phase === 'loading' && (
          <section className={s.card} aria-busy="true">
            <p role="status">Loading administration workspace…</p>
          </section>
        )}

        {phase === 'unavailable' && (
          <section className={s.card}>
            <div className={s.alert} role="alert">
              The administration service is currently unavailable. Please try again shortly.
            </div>
          </section>
        )}

        {phase === 'out' && (
          <section className={s.card} aria-labelledby="admin-signin-heading">
            <h2 id="admin-signin-heading">Administrator Sign-In · साइन इन करें</h2>
            <p className={s.muted}>
              Sign in with an authorized synthetic administration, HR, or schedule account (for example{' '}
              <code>instadmin@example.test</code>, <code>hr@example.test</code>, or <code>scheduleadmin@example.test</code> in local test mode).
            </p>
            {error && (
              <div className={s.alert} role="alert">
                {error}
              </div>
            )}
            <form className={s.form} onSubmit={handleLogin}>
              <div className={s.field}>
                <label htmlFor="admin-email">Work Email</label>
                <input id="admin-email" name="email" type="email" className={s.input} autoComplete="username" required />
              </div>
              <div className={s.field}>
                <label htmlFor="admin-password">Password</label>
                <input id="admin-password" name="password" type="password" className={s.input} autoComplete="current-password" required />
              </div>
              <div className={s.actions}>
                <button type="submit" className={s.btn} disabled={busy}>
                  {busy ? 'Signing in…' : 'Sign in'}
                </button>
              </div>
            </form>
          </section>
        )}

        {phase === 'in' && caps && caps.tenants.length > 1 && (
          <section className={s.card} aria-labelledby="multi-tenant-heading">
            <h2 id="multi-tenant-heading">Multiple institutions linked</h2>
            <div className={`${s.alert} ${s.alertWarn}`} role="alert">
              Multiple institutions are linked to this account. Multi-institution switching is not supported in this Control Centre;
              sign in with an account scoped to a single institution, or use <a href="/hr-attendance">HR Attendance</a> where supported.
            </div>
          </section>
        )}

        {phase === 'in' && caps && caps.tenants.length <= 1 && !caps.hasAny && (
          <section className={s.card} aria-labelledby="no-admin-heading">
            <h2 id="no-admin-heading">No administration access</h2>
            <p>
              This account does not hold any institutional configuration, staff assignment, or attendance review capability.
              Product administration accounts do not receive implicit access to institutional records.
            </p>
            <div className={s.actions}>
              {ws?.modules?.attendance?.includes('employee') && (
                <a href="/attendance" className={s.btn}>
                  Open My Attendance
                </a>
              )}
              {ws?.modules?.operations && (
                <a href="/chat" className={`${s.btn} ${s.btnSecondary}`}>
                  Open Operations Chat
                </a>
              )}
              <a href="/public" className={`${s.btn} ${s.btnSecondary}`}>
                Public School Info
              </a>
            </div>
          </section>
        )}

        {phase === 'in' && caps && caps.tenants.length === 1 && caps.hasAny && children({ ws, caps, user })}
      </main>
    </div>
  );
}
