// Daily exceptions (exception-first). Rows are the persisted calculations; nothing is loaded for the whole staff unless asked.
import { useCallback, useEffect, useState } from 'react';
import s from '../../styles/att.module.css';
import { read, calculate, today, addDays, longDate, flagLabel, rank, STATE_LABELS } from './api.js';

const PAGE = 50;
export default function Exceptions({ campus, ov }) {
  const [from, setFrom] = useState(addDays(today(), -6));
  const [to, setTo] = useState(today());
  const [dept, setDept] = useState('');
  const [all, setAll] = useState(false);
  const [rows, setRows] = useState(null);
  const [page, setPage] = useState(0);
  const [error, setError] = useState('');
  const [job, setJob] = useState(null);                  // recalculation progress / result
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
  const badRange = !from || !to || days < 1 || days > 62;

  const load = useCallback(async () => {
    if (badRange) { setError('Choose a period of 1 to 62 days.'); return; }
    setError(''); setRows(null);
    try {
      const r = await read('list_calculations', { from, to, ...(dept && { departmentId:dept }), reviewOnly:!all, limit:200 });
      setRows(r.calculations.sort((a, b) => rank(a.flags) - rank(b.flags) || (a.workDate < b.workDate ? 1 : -1) || a.employee.localeCompare(b.employee))); setPage(0);
    } catch (e) { setError(e.message); }
  }, [from, to, dept, all, badRange]);
  useEffect(() => { load(); }, [load]);

  async function recalc() {
    if (days > 31) { setError('Recalculate up to 31 days at a time.'); return; }
    setJob({ running:true, done:0, total:null, tally:null }); setError('');
    let offset = 0; const sum = { recorded:0, unchanged:0, notAssigned:0, finalizedMonth:0, ownRecord:0, notPermitted:0, failed:0 };
    try {
      for (;;) {
        const r = await calculate({ campusId:campus.campusId, from, to, ...(dept && { departmentId:dept }), offset });
        for (const k of Object.keys(sum)) sum[k] += r.tally[k] ?? 0;
        offset += r.tally.employees;
        setJob({ running:r.nextOffset !== null, done:offset, total:r.employeesInScope, tally:{ ...sum } });
        if (r.nextOffset === null) break;
      }
      await load();
    } catch (e) { setError(e.message); setJob(null); }
  }

  const flagCounts = {};
  for (const r of rows ?? []) for (const f of r.flags) flagCounts[f] = (flagCounts[f] ?? 0) + 1;
  const employees = new Set((rows ?? []).map(r => r.employeeId)).size;
  const shown = (rows ?? []).slice(page * PAGE, page * PAGE + PAGE);
  const canCalc = ov?.capabilities?.calcRecord;
  return (
    <section className={s.card} aria-labelledby="exc-h">
      <h2 id="exc-h">Attendance exceptions · उपस्थिति अपवाद</h2>
      {ov && ov.policy.versions.length === 0 && <p className={s.warn} role="note">Attendance rules are not configured for this campus. Lateness, absence and missing clock-out cannot be judged until a policy is published (Policy tab).</p>}
      <div className={s.row}>
        <label>From<input type="date" value={from} max={to} onChange={e => setFrom(e.target.value)} /></label>
        <label>To<input type="date" value={to} min={from} onChange={e => setTo(e.target.value)} /></label>
        {ov && <label>Department<select value={dept} onChange={e => setDept(e.target.value)}><option value="">All departments</option>{ov.departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>}
        <label className={s.inline}><input type="checkbox" checked={all} onChange={e => setAll(e.target.checked)} />Show all staff, not only exceptions</label>
      </div>
      {canCalc && <p className={s.noprint}><button type="button" className={s.primary} onClick={recalc} disabled={job?.running || badRange}>{job?.running ? 'Recalculating…' : 'Recalculate this period'}</button>
        <span className={s.muted}> Runs when you press it (no overnight job yet). Press it after punches, requests or schedule changes.</span></p>}
      {job && <p className={job.running ? s.warn : s.ok} role="status">{job.running ? 'Working… ' + job.done + ' of ' + (job.total ?? '?') + ' staff.' : 'Done. '}
        {job.tally && ` ${job.tally.recorded} day(s) recorded, ${job.tally.unchanged} unchanged` + (job.tally.finalizedMonth ? `, ${job.tally.finalizedMonth} in a finalized month (not changed)` : '') + (job.tally.notPermitted ? ', ' + job.tally.notPermitted + ' staff you may not calculate' : '') + (job.tally.failed ? ', ' + job.tally.failed + ' failed' : '') + '.'}</p>}
      {error && <p className={s.error} role="alert">{error}</p>}
      {!rows && !error && <p role="status">Loading…</p>}
      {rows && <>
        <p className={s.hi} role="status"><strong>{rows.length}</strong> employee-day{rows.length === 1 ? '' : 's'} {all ? 'recorded' : 'need review'}, involving <strong>{employees}</strong> {employees === 1 ? 'person' : 'different people'}.{rows.length === 200 && ' Showing the first 200 — narrow the dates or department.'}</p>
        {rows.length > 0 && <>
          <ul className={s.chips} aria-label="Flags in this list">{Object.entries(flagCounts).sort((a, b) => rank([a[0]]) - rank([b[0]]) || b[1] - a[1]).map(([f, n]) => <li key={f} className={s.chip}>{flagLabel(f)}: {n}</li>)}</ul>
          <p className={s.muted}>One day can carry several flags, so the flag counts add up to more than the number of employee-days.</p></>}
        {rows.length === 0 ? <p className={s.empty}>{all ? 'No calculations are recorded for this period yet. Use “Recalculate this period”.' : 'Nothing needs review in this period. If you expected records, press “Recalculate this period”.'}</p> :
          <div className={s.tablewrap}><table><caption className={s.sr}>Employee-days in this period</caption>
            <thead><tr><th scope="col">Employee</th><th scope="col">Date</th><th scope="col">Status</th><th scope="col">Flags</th></tr></thead>
            <tbody>{shown.map(r => <tr key={r.id}><th scope="row">{r.employee}</th><td>{longDate(r.workDate)}</td><td className={s.state}>{STATE_LABELS[r.presenceState]}{r.kind === 'amended' ? ' (amended)' : ''}</td>
              <td>{r.flags.length ? [...r.flags].sort((a, b) => rank([a]) - rank([b])).map(f => <span key={f} className={s.flag}>{flagLabel(f)}</span>) : '—'}</td></tr>)}</tbody></table></div>}
        {rows.length > PAGE && <div className={s.pager}><button type="button" disabled={page === 0} onClick={() => setPage(p => p - 1)}>Previous</button>
          <span>Page {page + 1} of {Math.ceil(rows.length / PAGE)}</span><button type="button" disabled={(page + 1) * PAGE >= rows.length} onClick={() => setPage(p => p + 1)}>Next</button></div>}
        <p className={s.muted}>Records are as of the last recalculation. A missing clock-in or clock-out is a review item, never an automatic absence or a penalty.</p>
      </>}
    </section>
  );
}
