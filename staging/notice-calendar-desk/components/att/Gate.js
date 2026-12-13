// Sign-in and workspace discovery for the attendance pages. Authorization is the database's; this only decides what to show.
import { useCallback, useEffect, useState } from 'react';
import s from '../../styles/att.module.css';
import { auth, workspace, setExpired } from './api.js';
import AppShell from '../app/AppShell.js';

export const SYNTHETIC = 'SYNTHETIC DEMONSTRATION — fictional people and data only. No real location, photograph or attendance record is collected.';

// Every campus this account can use, flattened with its grants' capabilities.
export function campusesOf(ws) {
  return (ws?.tenants ?? []).flatMap(t => t.campuses.map(c => ({ ...c, tenant:t.name,
    caps:new Set(c.grants.flatMap(g => g.capabilities)), roles:c.grants.map(g => g.role) })));
}

export default function Gate({ title, current, allow, denied, children }) {
  const [phase, setPhase] = useState('loading');           // loading | out | in | unavailable
  const [user, setUser] = useState(null);
  const [ws, setWs] = useState(null);
  const [error, setError] = useState('');
  const clear = useCallback(() => { setUser(null); setWs(null); setPhase('out'); }, []);
  const expire = useCallback(() => { setError('Your session ended. Please sign in again.'); clear(); }, [clear]);
  const enter = useCallback(async u => { setUser(u); setWs(await workspace()); setPhase('in'); }, []);

  useEffect(() => {
    setExpired(expire);
    auth.me().then(r => r.authenticated ? enter(r.user) : setPhase('out')).catch(() => setPhase('unavailable'));
  }, [enter, expire]);

  async function login(e) {
    e.preventDefault(); setError('');
    const f = new FormData(e.currentTarget);
    try { const r = await auth.login(String(f.get('email')), String(f.get('password'))); e.currentTarget?.reset?.(); await enter(r.user); }
    catch (err) { setError(err.message); setPhase('out'); }
  }
  async function logout() {
    try { await auth.logout(); clear(); setError(''); }
    catch (e) {
      if (e.status === 401) { clear(); setError(''); return; }      // already signed out
      setUser(null); setWs(null); setPhase('out');
      setError('Sign-out could not be confirmed; you may still be signed in on this device. Press Sign in to check, or try signing out again.');
    }
  }

  return (
    <>
      {phase === 'in' && <AppShell ws={ws} current={current} onSignOut={logout} />}
    <div className={s.page}>
      <header className={s.top}>
        <h1>{title}</h1>
        {phase === 'in' && <div className={s.who}><span>{user?.displayName ?? 'Signed in'}</span></div>}
      </header>
      <p className={s.banner} role="note">{SYNTHETIC}</p>
      <main id="main">
        {phase === 'loading' && <p role="status">Loading…</p>}
        {phase === 'unavailable' && <p className={s.error} role="alert">The attendance service is unavailable. Please try again shortly.</p>}
        {phase === 'out' && (
          <form className={s.card} onSubmit={login} aria-labelledby="signin">
            <h2 id="signin">Sign in · साइन इन करें</h2>
            {error && <p className={s.error} role="alert">{error}</p>}
            <label>Email<input name="email" type="email" autoComplete="username" required /></label>
            <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
            <button type="submit" className={s.primary}>Sign in</button>
          </form>
        )}
        {phase === 'in' && (allow(ws)
          ? children({ ws, user, logout, expire })
          : <div className={s.card}><h2>{denied.title}</h2><p>{denied.text}</p>{denied.href && <p><a href={denied.href}>{denied.link}</a></p>}</div>)}
      </main>
    </div>
    </>
  );
}
