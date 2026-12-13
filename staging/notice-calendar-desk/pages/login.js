import { useEffect, useState } from 'react';
import Head from 'next/head';
import { coreApi } from '../lib/core/client.js';
import { landingFor } from '../lib/app/workspaces.mjs';
import AppShell from '../components/app/AppShell.js';
import s from '../styles/app.module.css';

export default function Login() {
  const [phase, setPhase] = useState('loading');
  const [ws, setWs] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    coreApi.auth.me().then(async r => {
      if (!active) return;
      if (!r.authenticated) { setPhase('out'); return; }
      const w = await coreApi.workspace();
      if (!active) return;
      setWs(w);
      const landing = landingFor(w);
      if (landing) window.location.replace(landing);
      else setPhase('no-access');
    }).catch(() => { if (active) setPhase('unavailable'); });
    return () => { active = false; };
  }, []);
  async function submit(e) {
    e.preventDefault(); if (busy) return;
    setBusy(true); setError('');
    const form = e.currentTarget;
    const f = new FormData(form);
    try {
      await coreApi.auth.login(String(f.get('email')), String(f.get('password')));
      form.reset();
      const w = await coreApi.workspace();
      setWs(w);
      const landing = landingFor(w);
      if (landing) window.location.assign(landing);
      else setPhase('no-access');
    } catch (err) { setError(err.message); setPhase('out'); }
    finally { setBusy(false); }
  }
  async function signOut() {
    try { await coreApi.auth.logout(); setWs(null); setPhase('out'); setError(''); }
    catch { setWs(null); setPhase('out'); setError('Sign-out could not be confirmed. You may still be signed in on this device.'); }
  }
  return <div className={s.loginPage}>
    <Head><title>Sign in · School Operations Demo synthetic demonstration</title><meta name="viewport" content="width=device-width, initial-scale=1" /><meta name="robots" content="noindex" /></Head>
    {ws && <AppShell ws={ws} current="/login" onSignOut={signOut} />}
    <main id="main" className={s.loginCard}>
      <h1>School Operations Demo · Synthetic Demonstration</h1>
      <p>Fictional accounts and data only. No live school system is connected.</p>
      {phase === 'loading' && <p role="status">Checking session…</p>}
      {phase === 'unavailable' && <p role="alert">Sign-in service unavailable. Please retry.</p>}
      {error && <p role="alert">{error}</p>}
      {phase === 'no-access' && <p role="alert">Your account has no authorized workspace. Product administration does not grant institutional access.</p>}
      {phase === 'out' && <form onSubmit={submit}>
        <label>Email<input name="email" type="email" autoComplete="username" required /></label>
        <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
        <button type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>}
      <p><a href="/public">Public school information</a></p>
    </main>
  </div>;
}
