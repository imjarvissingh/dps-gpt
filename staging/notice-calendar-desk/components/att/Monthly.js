// Monthly summary, CSV, print, finalization (with explicit acknowledgement) and attributable amendment.
import { useCallback, useEffect, useState } from 'react';
import s from '../../styles/att.module.css';
import { read, write, amend, today, addDays, reportUrl } from './api.js';
import { monthRows } from '../../lib/att/csv.mjs';

export default function Monthly({ campus, ov }) {
  const prev = (() => { const d = today(); return addDays(d.slice(0, 7) + '-01', -1).slice(0, 7); })();
  const [month, setMonth] = useState(prev);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [ack, setAck] = useState(false);
  const [fix, setFix] = useState(null);                 // { employeeId, employee, workDate, reason }
  const [busy, setBusy] = useState(false);
  const first = month + '-01';
  const load = useCallback(async () => {
    setError(''); setData(null); setAck(false);
    try { setData(await read('get_month', { campusId:campus.campusId, month:first })); } catch (e) { setError(e.message); }
  }, [campus.campusId, first]);
  useEffect(() => { load(); }, [load]);

  const rows = data ? monthRows(data) : [];
  const unresolved = rows.reduce((n, r) => n + r.unresolved, 0);
  const nextFirst = (() => { const d = new Date(first + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString().slice(0, 10); })();
  const monthDone = nextFirst <= today();
  const canFinalize = ov?.capabilities?.monthFinalize && !data?.finalized && monthDone;

  async function finalize() {
    setBusy(true); setMsg(''); setError('');
    try { const r = await write('finalize_month', { campusId:campus.campusId, month:first, ...(ack && { acknowledgeUnresolved:true }) }); setMsg('Month finalized. ' + (r.unresolvedAcknowledged ? r.unresolvedAcknowledged + ' unresolved item(s) were acknowledged.' : '')); await load(); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }
  async function submitFix(e) {
    e.preventDefault(); setBusy(true); setError(''); setMsg('');
    try { await amend({ employeeId:fix.employeeId, workDate:fix.workDate, reason:fix.reason.trim() }); setMsg('Amendment recorded for ' + fix.employee + ' on ' + fix.workDate + '. The finalized figures are kept and a new revision was added.'); setFix(null); await load(); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  const c = r => r.counts;
  return (
    <section className={s.card} aria-labelledby="mo-h">
      <h2 id="mo-h">Monthly report · मासिक रिपोर्ट</h2>
      <div className={`${s.row} ${s.noprint}`}>
        <label>Month<input type="month" value={month} max={today().slice(0, 7)} onChange={e => e.target.value && setMonth(e.target.value)} /></label>
      </div>
      <p className={s.printonly}>SYNTHETIC DEMONSTRATION DATA — {campus.name} — {month}</p>
      {error && <p className={s.error} role="alert">{error}</p>}
      {msg && <p className={s.ok} role="status">{msg}</p>}
      {!data && !error && <p role="status">Loading…</p>}
      {data && <>
        <dl className={s.kv}>
          <dt>Scope</dt><dd>{campus.tenant} · {campus.name} (all departments you may view)</dd>
          <dt>Status</dt><dd><strong>{data.finalized ? 'Finalized' : 'Provisional'}</strong>{data.finalized ? ' on ' + String(data.finalized.finalizedAt).slice(0, 10) : ' — figures are live and can still change'}</dd>
          <dt>Unresolved items</dt><dd>{unresolved} <span className={s.muted}>(review items, uncalculated days and pending requests; one person can count more than once)</span></dd>
        </dl>
        {rows.length === 0 ? <p className={s.empty}>No staff were assigned to this campus in this month.</p> :
          <div className={s.tablewrap}><table><caption className={s.sr}>Monthly attendance summary</caption>
            <thead><tr><th scope="col">Employee</th><th scope="col">Present</th><th scope="col">Absent</th><th scope="col">Leave</th><th scope="col">Duty</th><th scope="col">Late</th><th scope="col">Early</th><th scope="col">No clock-out</th><th scope="col">Not calculated</th><th scope="col">Unresolved</th><th scope="col" className={s.noprint}><span className={s.sr}>Amend</span></th></tr></thead>
            <tbody>{rows.map(r => <tr key={r.employee + r.revision}><th scope="row">{r.employee}{r.revision > 1 ? ' (rev ' + r.revision + ')' : ''}</th><td>{c(r).present}</td><td>{c(r).absent}</td><td>{c(r).onLeave}</td><td>{c(r).onDuty}</td><td>{c(r).lateArrivals}</td><td>{c(r).earlyDepartures}</td><td>{c(r).missingClockOut}</td><td>{c(r).uncalculatedDays}</td><td>{r.unresolved}</td>
              <td className={s.noprint}>{data.finalized && ov?.capabilities?.calcRecord && <button type="button" onClick={() => { setFix({ employeeId:r.employeeId, employee:r.employee, workDate:first, reason:'' }); }}>Amend a day</button>}</td></tr>)}</tbody></table></div>}
        <p className={s.muted}>Limits: only days that have been calculated are counted (see “Not calculated”); no payroll, leave balances or overtime pay are computed. {data.finalized ? 'Finalized figures are never overwritten; later changes appear as amended revisions.' : ''}</p>
        <div className={`${s.row} ${s.noprint}`}>
          <a className={s.linkbtn} href={reportUrl(campus.campusId, first)} download>Download CSV</a>
          <button type="button" onClick={() => window.print()}>Print summary</button>
        </div>
        {canFinalize && <div className={`${s.preview} ${s.noprint}`}><h3>Finalize {month}</h3>
          <p>Finalizing locks this month: schedule, policy, punches, requests and calculations can no longer change it (only attributable amendments).</p>
          {unresolved > 0 && <label className={s.inline}><input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)} />I acknowledge that {unresolved} unresolved item(s) remain and want to finalize anyway.</label>}
          <p><button type="button" className={s.primary} disabled={busy || (unresolved > 0 && !ack)} onClick={finalize}>Finalize month</button></p></div>}
        {!data.finalized && ov?.capabilities?.monthFinalize && !monthDone && <p className={s.muted}>A month can be finalized only after it has ended.</p>}
      </>}
      {fix && <form onSubmit={submitFix} className={`${s.preview} ${s.noprint}`} aria-label="Amend a day">
        <h3>Amend {fix.employee}</h3>
        <label>Date<input type="date" required min={first} max={addDays(nextFirst, -1)} value={fix.workDate} onChange={e => setFix({ ...fix, workDate:e.target.value })} /></label>
        <label>Reason (at least 10 characters; recorded with your name)<textarea required minLength="10" maxLength="500" value={fix.reason} onChange={e => setFix({ ...fix, reason:e.target.value })} /></label>
        <div className={s.row}><button type="submit" className={s.primary} disabled={busy}>Record amendment</button><button type="button" onClick={() => setFix(null)}>Cancel</button></div>
      </form>}
    </section>
  );
}
