// F6-C HR / reviewer workspace. Tabs appear only for capabilities the server reports for this account; the database still decides every call.
import { useCallback, useEffect, useId, useState } from 'react';
import Head from 'next/head';
import { useRouter } from 'next/router';
import s from '../styles/att.module.css';
import Gate, { campusesOf } from '../components/att/Gate.js';
import { x } from '../components/att/api.js';
import Exceptions from '../components/att/Exceptions.js';
import Requests from '../components/att/Requests.js';
import Schedules from '../components/att/Schedules.js';
import Policy from '../components/att/Policy.js';
import Monthly from '../components/att/Monthly.js';

const TABS = [
  ['attendance', 'Attendance', c => c.caps.has('dept.read')],
  ['requests', 'Requests', c => c.caps.has('dept.read')],
  ['schedules', 'Schedules & Calendar', c => c.caps.has('schedule.read')],
  ['policy', 'Policy', c => c.caps.has('campus.read') || c.caps.has('schedule.read')],
  ['monthly', 'Monthly Reports', c => c.caps.has('month.read')]
];

function Workspace({ ws }) {
  const router = useRouter();
  const campuses = campusesOf(ws).filter(c => c.caps.size > 0);
  const [cid, setCid] = useState(campuses[0].campusId);
  const campus = campuses.find(c => c.campusId === cid);
  const tabs = TABS.filter(t => t[2](campus));
  const [tab, setTab] = useState(tabs[0][0]);
  const [ov, setOv] = useState(null);
  const [error, setError] = useState('');
  const id = useId();
  const reload = useCallback(() => x('overview', { campusId:cid }).then(o => { setOv(o); setError(''); }).catch(e => setError(e.message)), [cid]);
  const needsOverview = campus.caps.has('schedule.read') || campus.caps.has('campus.read');
  useEffect(() => { setOv(null); if (needsOverview) reload(); }, [reload, needsOverview]);
  useEffect(() => {
    const requested = router.query.tab === 'calendar' ? 'schedules' : router.query.tab;
    setTab(tabs.some(t => t[0] === requested) ? requested : tabs[0][0]);
  }, [cid, router.query.tab]); // Capability filter also applies to direct URLs and back/forward.

  function selectTab(next) {
    if (!tabs.some(t => t[0] === next)) return;
    setTab(next);
    router.push({ pathname:'/hr-attendance', query:{ tab:next } }, undefined, { shallow:true });
  }

  function onKey(e) {
    const i = tabs.findIndex(t => t[0] === tab);
    const j = e.key === 'ArrowRight' ? (i + 1) % tabs.length : e.key === 'ArrowLeft' ? (i + tabs.length - 1) % tabs.length : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : -1;
    if (j >= 0) { e.preventDefault(); selectTab(tabs[j][0]); document.getElementById(id + tabs[j][0])?.focus(); }
  }
  const needs = tab !== 'attendance' && tab !== 'requests' ? true : false;
  return (
    <>
      <p className={s.muted}>{campus.tenant} · {campuses.length > 1 ? <label className={s.inline}>Campus <select value={cid} onChange={e => setCid(e.target.value)}>{campuses.map(c => <option key={c.campusId} value={c.campusId}>{c.name}</option>)}</select></label> : campus.name}
        {' '}· {[...new Set(campus.roles)].map(r => r.replaceAll('_', ' ')).join(', ')}</p>
      <div className={s.tabs} role="tablist" aria-label="Attendance sections" onKeyDown={onKey}>
        {tabs.map(([k, label]) => <button key={k} id={id + k} type="button" role="tab" className={s.tab} aria-selected={tab === k} aria-controls={id + 'panel'} tabIndex={tab === k ? 0 : -1} onClick={() => selectTab(k)}>{label}</button>)}
      </div>
      <div id={id + 'panel'} role="tabpanel" aria-labelledby={id + tab}>
        {error && <p className={s.error} role="alert">{error}</p>}
        {needs && needsOverview && !ov && !error && <p role="status">Loading…</p>}
        {tab === 'attendance' && (!needsOverview || ov || error) && <Exceptions key={cid} campus={campus} ov={ov} />}
        {tab === 'requests' && <Requests key={cid} />}
        {tab === 'schedules' && ov && <Schedules key={cid} campus={campus} ov={ov} reload={reload} />}
        {tab === 'policy' && ov && <Policy key={cid} campus={campus} ov={ov} reload={reload} />}
        {tab === 'monthly' && ov && <Monthly key={cid} campus={campus} ov={ov} />}
      </div>
    </>
  );
}

export default function HrAttendance() {
  return (
    <>
      <Head><title>HR attendance · Sample School (demonstration)</title><meta name="viewport" content="width=device-width, initial-scale=1" /><meta name="robots" content="noindex" /></Head>
      <Gate title="HR attendance · एचआर उपस्थिति" current="/hr-attendance" allow={ws => campusesOf(ws).some(c => c.caps.size > 0)}
        denied={{ title:'No reviewer access', text:'This account has no attendance review, schedule or reporting role. Staff use the attendance page.', href:'/attendance', link:'Open my attendance' }}>
        {({ ws }) => <><Workspace ws={ws} /><p className={s.noprint}><a href="/attendance">My own attendance</a></p></>}
      </Gate>
    </>
  );
}
