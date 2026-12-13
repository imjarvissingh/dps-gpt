// F6-C staff attendance (mobile first). Clock events and requests are recorded by the database; every success message below is shown only
// after the server has answered, and every figure is re-read from the server afterwards. Evidence is SIMULATED: no location or camera API is used.
import { useCallback, useEffect, useRef, useState } from 'react';
import Head from 'next/head';
import s from '../styles/att.module.css';
import Gate, { campusesOf } from '../components/att/Gate.js';
import { read, write, newId, today, addDays, hhmm, longDate, hoursText, dayList, flagLabel, STATE_LABELS } from '../components/att/api.js';
import { resolveSchedule } from '../lib/att/policy.mjs';

const EVIDENCE = [['simulated_available', 'Normal (location and photo available)'], ['simulated_location_unavailable', 'Simulate: location unavailable'],
  ['simulated_photo_unavailable', 'Simulate: photo unavailable'], ['simulated_needs_review', 'Simulate: evidence needs review']];
const LEVEL = { override:'a one-time change for you', event:'a special event duty', employee:'your personal schedule', department:'your department schedule', default:'the campus schedule' };

function Today({ onChanged }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [evidence, setEvidence] = useState('simulated_available');
  const attempt = useRef(null);                       // { key, id }: the same request id is reused when the same action is retried

  const load = useCallback(async () => {
    try { setData(await read('my_today')); setError(''); } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  if (!data) return <section className={s.card} aria-busy={!error}>{error ? <p className={s.error} role="alert">{error}</p> : <p role="status">Loading today…</p>}</section>;
  const inputs = data.inputs, wd = data.workDate;
  const res = resolveSchedule(inputs, wd);
  const events = [...inputs.events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const last = events.at(-1);
  const open = last?.type === 'clock_in' && Date.now() - Date.parse(last.at) < 20 * 3600e3;
  const next = open ? 'clock_out' : 'clock_in';
  const todayEvents = events.filter(e => e.istDate === wd);

  async function punch() {
    setBusy(true); setNotice(''); setError('');
    const key = next + ':' + evidence;
    if (attempt.current?.key !== key) attempt.current = { key, id:newId() };
    try {
      const r = await write('punch', { type:next, evidenceStatus:evidence }, attempt.current.id);
      attempt.current = null;
      setNotice((r.replayed ? 'Already recorded earlier — your retry was safe. ' : 'Recorded. ') + (r.event.type === 'clock_in' ? 'Clock in' : 'Clock out') + ' at ' + hhmm(r.event.at) + ' IST (server time).');
      await load(); onChanged();
    } catch (e) { setError(e.message + (e.status >= 500 || !e.status ? ' Nothing was assumed saved; press the button again to retry safely.' : '')); }
    finally { setBusy(false); }
  }

  return (
    <section className={s.card} aria-labelledby="today-h">
      <h2 id="today-h">Today · आज — {longDate(wd)}</h2>
      <dl className={s.kv}>
        <dt>Working hours</dt>
        <dd>{res.outcome === 'resolved' ? (res.dayKind === 'off' ? 'Day off' + (res.holiday ? ' (' + res.holiday.name + ')' : '') : hoursText({ dayKind:res.dayKind, shifts:res.shifts })) +
          ' — from ' + LEVEL[res.level] : res.outcome === 'conflict' ? 'Two schedules overlap. Ask HR to resolve it.' : res.outcome === 'no_schedule' ? 'No schedule is set. Ask HR.' : 'You are not assigned today.'}</dd>
        <dt>Status</dt>
        <dd>{todayEvents.length === 0 && !open ? 'Not clocked in yet' : open ? 'Clocked in at ' + hhmm(last.at) : 'Clocked out at ' + hhmm(last.at)}</dd>
      </dl>
      {error && <p className={s.error} role="alert">{error}</p>}
      {notice && <p className={s.ok} role="status">{notice}</p>}
      <p><button type="button" className={`${s.primary} ${s.big}`} onClick={punch} disabled={busy}>
        {busy ? 'Saving…' : next === 'clock_in' ? 'Clock in · क्लॉक इन' : 'Clock out · क्लॉक आउट'}</button></p>
      <details className={s.noprint}>
        <summary>Simulate an evidence condition (demonstration only)</summary>
        <label>Evidence result to record
          <select value={evidence} onChange={e => setEvidence(e.target.value)}>{EVIDENCE.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <p className={s.muted}>This only labels the record for the demonstration. Nothing is read from your phone: no location, no camera. A missing check goes to review; it never marks you absent.</p>
      </details>
    </section>
  );
}

function History({ tick }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const to = today(), from = addDays(to, -13);
    Promise.all([read('my_history', { from:addDays(to, -13), to }), read('list_calculations', { from, to, limit:50 })])
      .then(([h, c]) => {
        const byDay = new Map(c.calculations.map(x => [x.workDate, x]));
        const punches = new Map();
        for (const e of h.inputs.events) { const d = e.istDate; punches.set(d, [...(punches.get(d) ?? []), e]); }
        setRows(Array.from({ length:14 }, (_, i) => addDays(to, -i)).map(d => ({ d, punches:(punches.get(d) ?? []).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)), calc:byDay.get(d) })));
      }).catch(e => setError(e.message));
  }, [tick]);
  return (
    <section className={s.card} aria-labelledby="hist-h">
      <h2 id="hist-h">My attendance · मेरी उपस्थिति (last 14 days)</h2>
      {error && <p className={s.error} role="alert">{error}</p>}
      {!rows && !error && <p role="status">Loading…</p>}
      {rows && <div className={s.tablewrap}><table><caption className={s.sr}>Attendance for the last 14 days</caption>
        <thead><tr><th scope="col">Date</th><th scope="col">Clock events (IST)</th><th scope="col">Official status</th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.d}><th scope="row">{longDate(r.d)}</th>
          <td>{r.punches.length ? r.punches.map(e => (e.type === 'clock_in' ? 'In ' : 'Out ') + hhmm(e.at)).join(' · ') : '—'}</td>
          <td>{r.calc ? <><span className={s.state}>{STATE_LABELS[r.calc.presenceState]}</span> {r.calc.flags.map(f => <span key={f} className={s.flag}>{flagLabel(f)}</span>)}</> : <span className={s.muted}>Not reviewed yet</span>}</td></tr>)}</tbody></table></div>}
      <p className={s.muted}>The official status is recorded by HR after review. Until then your clock events are shown as they were saved.</p>
    </section>
  );
}

const blank = { kind:'leave', fromDate:'', toDate:'', leaveType:'casual', part:'full', partMinutes:'', dutyType:'training', correctionEventType:'clock_in', proposedAt:'', reason:'' };
function Requests({ tick, onChanged }) {
  const [list, setList] = useState(null);
  const [f, setF] = useState(blank);
  const [error, setError] = useState('');
  const [fields, setFields] = useState([]);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const attempt = useRef(null);
  const load = useCallback(() => Promise.all([
    read('list_requests', { from:addDays(today(), -30), to:today(), limit:50 }),
    read('list_requests', { from:addDays(today(), 1), to:addDays(today(), 60), limit:50 })
  ]).then(([past, future]) => { setList([...new Map([...future.requests, ...past.requests].map(r => [r.id, r])).values()]); setError(''); }).catch(e => setError(e.message)), []);
  useEffect(() => { load(); }, [load, tick]);
  const set = k => e => setF(v => ({ ...v, [k]:e.target.value }));

  async function submit(e) {
    e.preventDefault(); setBusy(true); setError(''); setFields([]); setNotice('');
    const input = { kind:f.kind, fromDate:f.fromDate, reason:f.reason.trim(), ...(f.toDate && f.kind !== 'correction' && { toDate:f.toDate }) };
    if (f.kind === 'leave') Object.assign(input, { leaveType:f.leaveType, part:f.part, ...(f.part !== 'full' && f.partMinutes && { partMinutes:Number(f.partMinutes) }) });
    if (f.kind === 'on_duty') input.dutyType = f.dutyType;
    if (f.kind === 'correction') Object.assign(input, { correctionEventType:f.correctionEventType, proposedAt:f.proposedAt.length === 16 ? f.proposedAt + ':00+05:30' : f.proposedAt });
    const key = JSON.stringify(input);
    if (attempt.current?.key !== key) attempt.current = { key, id:newId() };
    try {
      const r = await write('create_request', input, attempt.current.id);
      attempt.current = null; setNotice((r.replayed ? 'This request was already submitted. ' : 'Submitted for review. ') + 'Status: ' + r.request.state + '.'); setF(blank); await load(); onChanged();
    } catch (err) { setError(err.message); setFields(err.fields ?? []); }
    finally { setBusy(false); }
  }
  async function cancel(r) {
    setError(''); setNotice('');
    try { await write('cancel_request', { requestId:r.id, expectedVersion:r.version }); setNotice('Request cancelled.'); await load(); onChanged(); }
    catch (e) { setError(e.message); await load(); }
  }
  return (
    <section className={s.card} aria-labelledby="req-h">
      <h2 id="req-h">Requests · अनुरोध</h2>
      <p className={s.muted}>Leave, off-campus duty or a correction to a missed clock event. A reviewer decides; nothing is approved automatically. Leave balances are not tracked in this demonstration.</p>
      <form onSubmit={submit} noValidate={false}>
        <label>What do you need?
          <select value={f.kind} onChange={set('kind')}><option value="leave">Leave · छुट्टी</option><option value="on_duty">Off-campus duty · ड्यूटी</option><option value="correction">Correct a clock event · सुधार</option></select></label>
        <div className={s.row}>
          <label>{f.kind === 'correction' ? 'Date of the event' : 'From'}<input type="date" required value={f.fromDate} onChange={set('fromDate')} /></label>
          {f.kind !== 'correction' && <label>To (optional)<input type="date" min={f.fromDate} value={f.toDate} onChange={set('toDate')} /></label>}
        </div>
        {f.kind === 'leave' && <div className={s.row}>
          <label>Type<select value={f.leaveType} onChange={set('leaveType')}>{['casual', 'sick', 'earned', 'maternity', 'emergency', 'other'].map(v => <option key={v} value={v}>{v}</option>)}</select></label>
          <label>Part of the day<select value={f.part} onChange={set('part')}><option value="full">Full day</option><option value="first_half">First part</option><option value="second_half">Last part</option></select></label>
          {f.part !== 'full' && <label>Minutes away (required)<input type="number" min="1" max="720" required value={f.partMinutes} onChange={set('partMinutes')} /></label>}
        </div>}
        {f.kind === 'on_duty' && <label>Kind of duty<select value={f.dutyType} onChange={set('dutyType')}>{['training', 'competition', 'coe_visit', 'bus_trip', 'inter_campus', 'other'].map(v => <option key={v} value={v}>{v.replaceAll('_', ' ')}</option>)}</select></label>}
        {f.kind === 'correction' && <div className={s.row}>
          <label>Which event<select value={f.correctionEventType} onChange={set('correctionEventType')}><option value="clock_in">Clock in</option><option value="clock_out">Clock out</option></select></label>
          <label>Correct time (IST)<input type="datetime-local" required value={f.proposedAt} onChange={set('proposedAt')} /></label></div>}
        <label>Reason (required)<textarea required maxLength="500" value={f.reason} onChange={set('reason')} aria-describedby="reason-help" /></label>
        <p id="reason-help" className={s.muted}>One or two sentences. This is shown to the reviewer.</p>
        {error && <div className={s.error} role="alert">{error}{fields.length > 0 && <ul>{fields.map(x => <li key={x}>{x.replace('$.', '')}</li>)}</ul>}</div>}
        {notice && <p className={s.ok} role="status">{notice}</p>}
        <button type="submit" className={s.primary} disabled={busy}>{busy ? 'Submitting…' : 'Submit request'}</button>
      </form>
      <h3>My requests</h3>
      {!list ? <p role="status">Loading…</p> : list.length === 0 ? <p className={s.empty}>No requests in this period.</p> :
        <div className={s.tablewrap}><table><thead><tr><th scope="col">Request</th><th scope="col">Dates</th><th scope="col">Status</th><th scope="col"><span className={s.sr}>Action</span></th></tr></thead>
          <tbody>{list.map(r => <tr key={r.id}><td>{r.kind.replace('_', '-')}{r.leaveType ? ' · ' + r.leaveType : ''}<div className={s.muted}>{r.reason}</div></td>
            <td>{r.fromDate}{r.toDate !== r.fromDate ? ' → ' + r.toDate : ''}</td><td className={s.state}>{r.state}</td>
            <td>{r.state === 'pending' && <button type="button" onClick={() => cancel(r)}>Cancel request</button>}</td></tr>)}</tbody></table></div>}
    </section>
  );
}

export default function Attendance() {
  const [tick, setTick] = useState(0);
  const bump = () => setTick(t => t + 1);
  return (
    <>
      <Head><title>My attendance · Sample School (demonstration)</title><meta name="viewport" content="width=device-width, initial-scale=1" /><meta name="robots" content="noindex" /></Head>
      <Gate title="My attendance · मेरी उपस्थिति" current="/attendance"
        allow={ws => campusesOf(ws).some(c => c.employee)}
        denied={{ title:'No attendance record', text:'This account is not an employee with a current attendance assignment. Reviewers use the HR attendance page.', href:'/hr-attendance', link:'Open HR attendance' }}>
        {({ ws }) => {
          const c = campusesOf(ws).find(x => x.employee);
          return <><p className={s.muted}>{c.tenant} · {c.name}</p><Today onChanged={bump} /><History tick={tick} /><Requests tick={tick} onChanged={bump} />
            {campusesOf(ws).some(x => x.caps.size) && <p><a href="/hr-attendance">Open HR attendance</a></p>}</>;
        }}
      </Gate>
    </>
  );
}
