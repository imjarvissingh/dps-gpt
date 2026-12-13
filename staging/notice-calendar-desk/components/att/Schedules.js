// Departmental schedule manager (no code, no identifiers, no JSON): change working hours, preview the effect, publish.
// The preview is informative; publication is re-checked by the database (capability, expected version, finalized months, overlaps).
import { useCallback, useEffect, useState } from 'react';
import s from '../../styles/att.module.css';
import { read, write, x, today, addDays, longDate, WEEKDAYS, dayList, hoursText } from './api.js';

const clone = v => JSON.parse(JSON.stringify(v));
const DEFAULT_SHIFT = { start:'08:00', end:'15:00', breakMinutes:'' };

function ChangeForm({ campus, ov, dept, onPublished, onCancel }) {
  const base = dept.current ?? ov.campusDefault?.current ?? null;
  const [from, setFrom] = useState(addDays(today(), 1));
  const [to, setTo] = useState('');
  const [weekdays, setWeekdays] = useState(base?.weekdays ?? [1, 2, 3, 4, 5, 6]);
  const [dayKind, setDayKind] = useState(base?.dayKind ?? 'work');
  const [shifts, setShifts] = useState(base?.shifts?.length ? base.shifts.map(sh => ({ breakMinutes:'', ...sh })) : [clone(DEFAULT_SHIFT)]);
  const [preview, setPreview] = useState(null);          // { key, data }
  const [error, setError] = useState('');
  const [fields, setFields] = useState([]);
  const [busy, setBusy] = useState(false);

  const version = { effectiveFrom:from, ...(to && { effectiveTo:to }), weekdays:[...weekdays].sort(), dayKind,
    shifts:dayKind === 'off' ? [] : shifts.map(sh => ({ start:sh.start, end:sh.end, ...(Number(sh.breakMinutes) > 0 && { breakMinutes:Number(sh.breakMinutes) }) })) };
  const key = JSON.stringify(version);
  const fresh = preview?.key === key;
  const setShift = (i, k, v) => setShifts(a => a.map((sh, j) => j === i ? { ...sh, [k]:v } : sh));
  const toggleDay = n => setWeekdays(w => w.includes(n) ? w.filter(x => x !== n) : [...w, n]);
  const invalid = !from || (to && to < from) || weekdays.length === 0 || (dayKind === 'work' && shifts.some(sh => !sh.start || !sh.end));

  async function doPreview() {
    setError(''); setFields([]); setBusy(true);
    try { setPreview({ key, data:await x('schedule_impact', { campusId:campus.campusId, departmentId:dept.id, effectiveFrom:from, ...(to && { effectiveTo:to }), weekdays:version.weekdays }) }); }
    catch (e) { setError(e.message); setFields(e.fields ?? []); }
    finally { setBusy(false); }
  }
  async function publish() {
    setError(''); setFields([]); setBusy(true);
    try {
      const r = await x('publish_schedule_change', { campusId:campus.campusId, departmentId:dept.id, ...(dept.definitionId && { expectedVersion:dept.version }), version });
      onPublished(`Published. ${dept.name} works ${hoursText(version)} from ${longDate(from)}${to ? ' to ' + longDate(to) + ', then returns to the previous hours' : ''}. Recalculate attendance from ${r.recalculateFrom} to apply it to existing records.`);
    } catch (e) { setError(e.status === 409 ? e.message + ' Your entries are kept. Reload this page to review the current schedule before trying again.' : e.message); setFields(e.fields ?? []); }
    finally { setBusy(false); }
  }
  const p = preview?.data;
  const blockers = p ? [p.reachesFinalizedMonth && 'The start date falls in a finalized month. Choose a date after it.',
    !p.startsAfterCurrent && 'A schedule change already starts on or after ' + (p.currentFrom ?? 'this date') + '. Choose a later start date.',
    p.sameLevelConflict && 'Another schedule for this department overlaps these dates.'].filter(Boolean) : [];
  return (
    <section className={s.preview} aria-labelledby="chg-h">
      <h3 id="chg-h">Change working hours · कार्य समय बदलें — {dept.name}</h3>
      <p className={s.muted}>Applies to everyone in {dept.name} ({dept.employeeCount} assigned today). People with their own individual schedule keep it.</p>
      <div className={s.row}>
        <label>Starts on<input type="date" required min={addDays(today(), 0)} value={from} onChange={e => setFrom(e.target.value)} /></label>
        <label>Ends on (optional — leave empty for a permanent change)<input type="date" min={from} value={to} onChange={e => setTo(e.target.value)} /></label>
      </div>
      <fieldset className={s.field}><legend>Working days</legend>
        {WEEKDAYS.map((d, i) => <label key={d} className={s.inline}><input type="checkbox" checked={weekdays.includes(i + 1)} onChange={() => toggleDay(i + 1)} />{d}</label>)}
      </fieldset>
      <label>These days are<select value={dayKind} onChange={e => setDayKind(e.target.value)}><option value="work">Working days</option><option value="off">Days off</option></select></label>
      {dayKind === 'work' && shifts.map((sh, i) => <div className={s.row} key={i} role="group" aria-label={'Shift ' + (i + 1)}>
        <label>{shifts.length > 1 ? 'Shift ' + (i + 1) + ' starts' : 'Starts at'}<input type="time" required value={sh.start} onChange={e => setShift(i, 'start', e.target.value)} /></label>
        <label>Ends at<input type="time" required value={sh.end} onChange={e => setShift(i, 'end', e.target.value)} /></label>
        <label>Break (minutes)<input type="number" min="0" max="240" value={sh.breakMinutes} onChange={e => setShift(i, 'breakMinutes', e.target.value)} /></label>
        {shifts.length > 1 && <button type="button" onClick={() => setShifts(a => a.filter((_, j) => j !== i))}>Remove shift</button>}
      </div>)}
      {dayKind === 'work' && shifts.length < 2 && <p><button type="button" onClick={() => setShifts(a => [...a, { start:'13:00', end:'16:00', breakMinutes:'' }])}>Add a second shift (split day)</button></p>}
      {error && <div className={s.error} role="alert">{error}{fields.length > 0 && <ul>{fields.map(f => <li key={f}>{f.replace('$.', '')}</li>)}</ul>}</div>}
      <div className={s.row}>
        <button type="button" disabled={busy || invalid} onClick={doPreview}>Preview changes · पूर्वावलोकन</button>
        <button type="button" className={s.primary} disabled={busy || !fresh || blockers.length > 0} onClick={publish}>Publish schedule · प्रकाशित करें</button>
        <button type="button" className={s.ghost} onClick={onCancel}>Cancel</button>
      </div>
      {!fresh && preview && <p className={s.warn} role="status">You changed something after the preview. Preview again before publishing.</p>}
      {fresh && p && <div role="region" aria-label="Preview of this change" aria-live="polite">
        <h4>What will change</h4>
        <dl className={s.kv}>
          <dt>Department</dt><dd>{p.department}</dd>
          <dt>Existing hours</dt><dd>{hoursText(base)} · {dayList(base?.weekdays)}{dept.current ? '' : ' (campus default — this department has no schedule of its own yet)'}</dd>
          <dt>New hours</dt><dd>{hoursText(version)} · {dayList(version.weekdays)}</dd>
          <dt>Effective</dt><dd>{longDate(from)}{to ? ' to ' + longDate(to) + ' — then the previous hours return from ' + longDate(addDays(to, 1)) : ' onward, until changed again'}</dd>
          <dt>People covered</dt><dd>{p.employeesAffected} assigned during these dates</dd>
          <dt>Earlier records</dt><dd>Nothing before the start date changes. {p.recordedCalculations > 0 ? p.recordedCalculations + ' daily calculation(s) already recorded from the start date will need recalculation.' : 'No calculations are recorded from the start date yet.'}</dd>
        </dl>
        {p.individualOverrides > 0 && <p className={s.warn}>{p.individualOverrides} individual schedule(s) in this department overlap these dates. They keep priority for those people.</p>}
        {p.eventSchedules > 0 && <p className={s.warn}>{p.eventSchedules} special-event schedule(s) overlap these dates and keep priority for the people on them.</p>}
        {p.holidaysInRange > 0 && <p className={s.muted}>{p.holidaysInRange} school holiday(s) fall in this period and stay days off.</p>}
        {blockers.map(b => <p key={b} className={s.error} role="alert">{b}</p>)}
      </div>}
    </section>
  );
}

function Individual({ campus, people, onDone }) {
  const [f, setF] = useState({ employeeId:'', from:addDays(today(), 1), to:addDays(today(), 1), start:'09:00', end:'15:00' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = k => e => setF(v => ({ ...v, [k]:e.target.value }));
  async function submit(e) {
    e.preventDefault(); setBusy(true); setError('');
    const who = people.find(p => p.id === f.employeeId);
    try {
      await write('create_schedule', { campusId:campus.campusId, kind:'override', name:('Change for ' + who.name).slice(0, 80), employeeId:f.employeeId,
        version:{ effectiveFrom:f.from, effectiveTo:f.to, dayKind:'work', shifts:[{ start:f.start, end:f.end }] } });
      onDone(`Individual change published for ${who.name}, ${longDate(f.from)}${f.to !== f.from ? ' to ' + longDate(f.to) : ''}.`);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} className={s.card} aria-labelledby="ind-h">
      <h3 id="ind-h">One person, short period · एक व्यक्ति</h3>
      <label>Person<select required value={f.employeeId} onChange={set('employeeId')}><option value="">Choose…</option>{people.map(p => <option key={p.id} value={p.id}>{p.name} — {p.department}</option>)}</select></label>
      <div className={s.row}>
        <label>From<input type="date" required min={today()} value={f.from} onChange={set('from')} /></label>
        <label>To<input type="date" required min={f.from} value={f.to} onChange={set('to')} /></label>
        <label>Starts at<input type="time" required value={f.start} onChange={set('start')} /></label>
        <label>Ends at<input type="time" required value={f.end} onChange={set('end')} /></label>
      </div>
      {error && <p className={s.error} role="alert">{error}</p>}
      <button type="submit" className={s.primary} disabled={busy}>Publish individual change</button>
    </form>
  );
}

export default function Schedules({ campus, ov, reload }) {
  const can = ov.capabilities.scheduleWrite;
  const [list, setList] = useState(null);
  const [people, setPeople] = useState([]);
  const [editing, setEditing] = useState(null);
  const [msg, setMsg] = useState('');
  const [holiday, setHoliday] = useState({ date:'', name:'' });
  const [herr, setHerr] = useState('');
  const loadList = useCallback(() => read('list_schedules', { campusId:campus.campusId }).then(setList).catch(e => setMsg('! ' + e.message)), [campus.campusId]);
  useEffect(() => { loadList(); x('scope_employees', { campusId:campus.campusId, limit:100 }).then(r => setPeople(r.employees)).catch(() => {}); }, [loadList, campus.campusId]);
  const done = async text => { if (text) setMsg(text); setEditing(null); await Promise.all([reload(), loadList()]); };
  const nameOf = id => people.find(p => p.id === id)?.name ?? 'A staff member';
  const individual = (list?.schedules ?? []).filter(d => ['override', 'employee', 'event'].includes(d.kind));

  async function addHoliday(e) {
    e.preventDefault(); setHerr('');
    try { await write('save_holiday', { campusId:campus.campusId, date:holiday.date, name:holiday.name.trim() }); setMsg(`Holiday saved: ${holiday.name.trim()} on ${longDate(holiday.date)}. Recalculate attendance from that date to apply it.`); setHoliday({ date:'', name:'' }); await reload(); }
    catch (err) { setHerr(err.message); }
  }
  return (
    <div>
      <section className={s.card} aria-labelledby="sch-h">
        <h2 id="sch-h">Working hours by department · विभाग का समय</h2>
        {msg && <p className={msg.startsWith('! ') ? s.error : s.ok} role={msg.startsWith('! ') ? 'alert' : 'status'}>{msg.replace(/^! /, '')}</p>}
        <div className={s.tablewrap}><table><caption className={s.sr}>Current working hours by department</caption>
          <thead><tr><th scope="col">Department</th><th scope="col" className={s.staffHeader}>Staff</th><th scope="col">Working hours</th><th scope="col">Days</th><th scope="col">Scheduled changes</th>{can && <th scope="col"><span className={s.sr}>Action</span></th>}</tr></thead>
          <tbody>
            {ov.campusDefault && <tr><th scope="row">Campus default <span className={s.muted}>(used when a department has none)</span></th><td>—</td><td>{hoursText(ov.campusDefault.current)}</td><td>{dayList(ov.campusDefault.current?.weekdays)}</td><td>—</td>{can && <td />}</tr>}
            {ov.departments.map(d => <tr key={d.id}><th scope="row">{d.name}</th><td>{d.employeeCount}</td><td>{d.current ? hoursText(d.current) : <span className={s.muted}>Follows campus default</span>}</td><td>{d.current ? dayList(d.current.weekdays) : '—'}</td>
              <td>{d.upcoming.length ? d.upcoming.map(u => <div key={u.versionId}>{longDate(u.effectiveFrom)}: {hoursText(u)}</div>) : '—'}</td>
              {can && <td><button type="button" onClick={() => { setEditing(d.id); setMsg(''); }}>Change working hours</button></td>}</tr>)}
          </tbody></table></div>
        {!can && <p className={s.muted}>You can view schedules. Only a schedule administrator can change them.</p>}
      </section>
      {can && editing && <ChangeForm key={editing} campus={campus} ov={ov} dept={ov.departments.find(d => d.id === editing)} onPublished={done} onCancel={() => setEditing(null)} />}
      {can && <Individual campus={campus} people={people} onDone={done} />}
      <section className={s.card} aria-labelledby="ovr-h">
        <h2 id="ovr-h">Individual and event schedules</h2>
        {!list ? <p role="status">Loading…</p> : individual.length === 0 ? <p className={s.empty}>None.</p> :
          <div className={s.tablewrap}><table><thead><tr><th scope="col">Schedule</th><th scope="col">Type</th><th scope="col">Person</th><th scope="col">Dates</th><th scope="col">Hours</th></tr></thead>
            <tbody>{individual.map(d => { const v = d.versions?.at(-1); return <tr key={d.id}><th scope="row">{d.name}</th><td>{d.kind === 'override' ? 'One-time change' : d.kind === 'employee' ? 'Standing individual' : 'Special event'}</td>
              <td>{d.employeeId ? nameOf(d.employeeId) : 'Event team'}</td><td>{v ? v.effectiveFrom + (v.effectiveTo ? ' → ' + v.effectiveTo : ' onward') : '—'}</td><td>{hoursText(v)}</td></tr>; })}</tbody></table></div>}
      </section>
      <section className={s.card} aria-labelledby="cal-h">
        <h2 id="cal-h">School calendar · कैलेंडर</h2>
        <p className={s.muted}>Days with no school. Attendance treats them as days off. (Removing a holiday is not available yet.)</p>
        {ov.holidays.length === 0 ? <p className={s.empty}>No holidays are set.</p> : <ul>{ov.holidays.map(h => <li key={h.date}>{longDate(h.date)} — {h.name}</li>)}</ul>}
        {can && <form onSubmit={addHoliday}><div className={s.row}>
          <label>Date<input type="date" required value={holiday.date} onChange={e => setHoliday({ ...holiday, date:e.target.value })} /></label>
          <label>Name<input type="text" required maxLength="80" value={holiday.name} onChange={e => setHoliday({ ...holiday, name:e.target.value })} /></label>
          <button type="submit" className={s.primary}>Add holiday</button></div>{herr && <p className={s.error} role="alert">{herr}</p>}</form>}
      </section>
      <section className={s.card} aria-labelledby="ver-h">
        <h2 id="ver-h">Schedule history</h2>
        {!list ? <p role="status">Loading…</p> : <>
          {list.schedules.filter(d => ['default', 'department'].includes(d.kind)).map(d => <details key={d.id}><summary>{d.name} — {d.versions?.length ?? 0} version(s)</summary>
            <ol>{(d.versions ?? []).map(v => <li key={v.id}>From {v.effectiveFrom}{v.effectiveTo ? ' to ' + v.effectiveTo : ''}: {hoursText(v)} · {dayList(v.weekdays)}</li>)}</ol></details>)}
          <p className={s.muted}>Older versions are never overwritten. Authorized administrators can review configuration history and restore supported settings in the Control Centre.</p></>}
      </section>
    </div>
  );
}
