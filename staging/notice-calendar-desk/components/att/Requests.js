// Reviewer view of leave / on-duty / correction requests. Decisions are made by the database (role, department scope, no self-approval).
import { useCallback, useEffect, useState } from 'react';
import s from '../../styles/att.module.css';
import { read, write, newId, today, addDays, hhmm, longDate } from './api.js';

function Detail({ r }) {
  const [events, setEvents] = useState(null);
  const [err, setErr] = useState('');
  async function show() {
    try { const d = await read('calc_inputs', { employeeId:r.employeeId, from:r.fromDate, to:r.fromDate }); setEvents(d.inputs.events.filter(e => e.istDate === r.fromDate)); }
    catch (e) { setErr(e.message); }
  }
  return (
    <div className={s.grid2}>
      <dl className={s.kv}>
        <dt>Requested</dt><dd>{r.kind.replace('_', '-')}{r.leaveType ? ' (' + r.leaveType + ')' : ''}{r.dutyType ? ' (' + r.dutyType.replaceAll('_', ' ') + ')' : ''}</dd>
        <dt>Dates</dt><dd>{longDate(r.fromDate)}{r.toDate !== r.fromDate ? ' → ' + longDate(r.toDate) : ''}</dd>
        {r.part && r.part !== 'full' && <><dt>Part of day</dt><dd>{r.part.replace('_', ' ')}{r.partMinutes ? ', ' + r.partMinutes + ' min' : ''}</dd></>}
        {r.kind === 'correction' && <><dt>Proposed</dt><dd>{r.correctionEventType.replace('_', ' ')} at {hhmm(r.proposedAt)} IST</dd></>}
        <dt>Reason</dt><dd>{r.reason}</dd>
      </dl>
      {r.kind === 'correction' && <div>
        <p><strong>Currently recorded</strong></p>
        {events ? (events.length ? <ul>{events.map(e => <li key={e.id}>{e.type.replace('_', ' ')} at {hhmm(e.at)} IST</li>)}</ul> : <p>No clock events on that day.</p>) :
          <button type="button" onClick={show}>Show recorded clock events</button>}
        {err && <p className={s.error} role="alert">{err}</p>}
      </div>}
    </div>
  );
}

export default function Requests() {
  const [state, setState] = useState('pending');
  const [rows, setRows] = useState(null);
  const [open, setOpen] = useState(null);
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState({ type:'', text:'' });
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    setRows(null);
    return read('list_requests', { state, from:addDays(today(), -30), to:addDays(today(), 60), limit:50 }).then(r => setRows(r.requests)).catch(e => setMsg({ type:'error', text:e.message }));
  }, [state]);
  useEffect(() => { load(); }, [load]);

  async function decide(r, decision) {
    if (decision !== 'approve' && reason.trim().length < 3) { setMsg({ type:'error', text:'Please give a reason before rejecting.' }); return; }
    setBusy(true); setMsg({ type:'', text:'' });
    try {
      const out = await write('decide_request', { requestId:r.id, decision, expectedVersion:r.version, ...(reason.trim() && { reason:reason.trim() }) }, newId());
      setMsg({ type:'ok', text:`${r.employee}: request ${out.request.state}. Recalculate from ${out.request.recalculateFrom} so the day reflects it.` }); setOpen(null); setReason(''); await load();
    } catch (e) { setMsg({ type:'error', text:e.code === 'forbidden' ? e.message + ' (You cannot decide your own request or one outside your department.)' : e.message }); await load(); }
    finally { setBusy(false); }
  }
  return (
    <section className={s.card} aria-labelledby="rq-h">
      <h2 id="rq-h">Requests · अनुरोध</h2>
      <label>Show<select value={state} onChange={e => setState(e.target.value)}>{['pending', 'approved', 'rejected', 'cancelled'].map(v => <option key={v} value={v}>{v}</option>)}</select></label>
      {msg.text && <p className={msg.type === 'ok' ? s.ok : s.error} role={msg.type === 'ok' ? 'status' : 'alert'}>{msg.text}</p>}
      {!rows ? <p role="status">Loading…</p> : rows.length === 0 ? <p className={s.empty}>No {state} requests in the last 30 / next 60 days.</p> :
        <div className={s.tablewrap}><table><thead><tr><th scope="col">Employee</th><th scope="col">Request</th><th scope="col">Dates</th><th scope="col">Status</th><th scope="col"><span className={s.sr}>Open</span></th></tr></thead>
          <tbody>{rows.map(r => <tr key={r.id}><th scope="row">{r.employee}</th><td>{r.kind.replace('_', '-')}</td><td>{r.fromDate}{r.toDate !== r.fromDate ? ' → ' + r.toDate : ''}</td><td className={s.state}>{r.state}</td>
            <td><button type="button" aria-expanded={open === r.id} onClick={() => { setOpen(open === r.id ? null : r.id); setReason(''); setMsg({ type:'', text:'' }); }}>{open === r.id ? 'Close' : 'Review'}</button></td></tr>)}</tbody></table></div>}
      {rows?.filter(r => r.id === open).map(r => <div key={r.id} className={s.preview} role="group" aria-label={'Request from ' + r.employee}>
        <Detail r={r} />
        {r.state === 'pending' && <>
          <label>Reason (required to reject)<textarea value={reason} maxLength="500" onChange={e => setReason(e.target.value)} /></label>
          <div className={s.row}><button type="button" className={s.primary} disabled={busy} onClick={() => decide(r, 'approve')}>Approve</button>
            <button type="button" className={s.danger} disabled={busy} onClick={() => decide(r, 'reject')}>Reject</button></div></>}
      </div>)}
    </section>
  );
}
