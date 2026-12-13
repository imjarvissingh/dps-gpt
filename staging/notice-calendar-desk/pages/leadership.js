import { useEffect, useState } from 'react';
import Head from 'next/head';
import AppShell from '../components/app/AppShell.js';
import { coreApi } from '../lib/core/client.js';
import s from '../styles/app.module.css';

function leadershipCampuses(ws) {
  if (ws?.tenants?.length !== 1) return [];
  return (ws.tenants[0].campuses ?? []).filter(c => (c.grants ?? []).some(g => g.role === 'leadership_reviewer' && (g.capabilities ?? []).includes('campus.read')));
}

export default function Leadership() {
  const [phase, setPhase] = useState('loading');
  const [ws, setWs] = useState(null);
  const [campusId, setCampusId] = useState('');
  const [overview, setOverview] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    coreApi.auth.me().then(async r => {
      if (!r.authenticated) { if (active) setPhase('out'); return; }
      const w = await coreApi.workspace();
      if (!active) return;
      setWs(w);
      const campuses = leadershipCampuses(w);
      if (!campuses.length) { setPhase('denied'); return; }
      setCampusId(campuses[0].campusId);
      setPhase('in');
    }).catch(() => { if (active) setPhase('unavailable'); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!campusId) return;
    let active = true;
    setOverview(null); setError('');
    coreApi.attOverview(campusId).then(o => { if (active) setOverview(o); }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [campusId]);
  async function signOut() {
    try { await coreApi.auth.logout(); setError(''); }
    catch { setError('Sign-out could not be confirmed. You may still be signed in on this device.'); }
    setOverview(null); setWs(null); setPhase('out');
  }
  const campuses = leadershipCampuses(ws);
  const campus = campuses.find(c => c.campusId === campusId);
  const assigned = overview?.departments?.reduce((n, d) => n + Number(d.employeeCount || 0), 0);
  const today = overview?.today;
  const month = today?.slice(0, 7);
  const finalized = overview?.finalizedMonths?.includes(month + '-01');
  const policy = overview?.policy?.versions?.at(-1);
  const missingPolicy = !policy || Object.values(policy.values ?? {}).some(v => v == null);
  return <div className={s.loginPage}>
    <Head><title>Leadership overview · School Operations Demo synthetic demonstration</title><meta name="viewport" content="width=device-width, initial-scale=1" /><meta name="robots" content="noindex" /></Head>
    {ws && <AppShell ws={ws} current="/leadership" onSignOut={signOut} />}
    <main id="main" className={s.leadershipMain}>
      <h1>Leadership overview</h1>
      <p role="note">SYNTHETIC DEMONSTRATION — fictional institutional information only. No evidence, photographs or location data is shown.</p>
      {phase === 'loading' && <p role="status">Checking your workspace…</p>}
      {phase === 'out' && <p>Sign in through the <a href="/login">shared sign-in page</a>.</p>}
      {phase === 'unavailable' && <p role="alert">Leadership service unavailable. Please retry.</p>}
      {phase === 'denied' && <p role="alert">This account has no explicit attendance leadership grant. Product administration does not grant institutional access.</p>}
      {phase === 'in' && <>
        {campuses.length > 1 && <label>Campus <select value={campusId} onChange={e => setCampusId(e.target.value)}>{campuses.map(c => <option key={c.campusId} value={c.campusId}>{c.name}</option>)}</select></label>}
        <p>{ws.tenants[0].name} · {campus?.name} · {today || 'Loading date…'}</p>
        {error && <p role="alert">{error}</p>}
        {!overview && !error && <p role="status">Loading authorized summary…</p>}
        {overview && <>
          <section className={s.leadershipCards} aria-label="Campus status">
            <article><h2>Assigned staff</h2><p>{assigned}</p><small>Current assignments in departments listed below. This is not today's attendance or an absence count.</small></article>
            <article><h2>Daily attendance</h2><p>Review in HR Attendance</p><small>A complete campus-wide calculation aggregate is not available; no absence or presence count is inferred.</small></article>
            <article><h2>Monthly reporting</h2><p>{month}: {finalized ? 'Finalized' : 'Provisional'}</p><small>Current calendar month status for this campus.</small></article>
            <article><h2>Attendance policy</h2><p>{missingPolicy ? 'Configuration required' : 'Configured'}</p><small>Unknown institutional values remain unconfigured.</small></article>
          </section>
          <section><h2>Departments</h2><table className={s.leadershipTable}><thead><tr><th scope="col">Department</th><th scope="col">Currently assigned staff</th><th scope="col">Exceptions</th></tr></thead><tbody>{overview.departments.map(d => <tr key={d.id}><th scope="row">{d.name}</th><td>{d.employeeCount}</td><td>Open HR Attendance for authorized review</td></tr>)}</tbody></table></section>
          <section><h2>Next decisions</h2><p>Review unresolved attendance and monthly status in the existing authorized workspaces. No individual staff ranking is shown.</p><p><a href="/hr-attendance?tab=attendance">HR exceptions</a> · <a href="/hr-attendance?tab=monthly">Monthly reports</a>{ws.modules.operations && <> · <a href="/chat">Operations summaries</a></>}</p></section>
        </>}
      </>}
    </main>
  </div>;
}
