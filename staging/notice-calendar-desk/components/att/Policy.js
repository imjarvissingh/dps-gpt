// Attendance rules. Values come from the database; an absent value is shown as “Not configured”, never replaced by a default.
import { useState } from 'react';
import s from '../../styles/att.module.css';
import { write, today, addDays, longDate } from './api.js';

const FIELDS = [
  ['graceLateMinutes', 'Late-arrival grace period', 'minutes after the shift starts before a clock-in counts as late', 240],
  ['earlyDepartureMinutes', 'Early-departure tolerance', 'minutes before the shift ends that are still accepted', 240],
  ['halfDayThresholdMinutes', 'Half-day threshold', 'worked minutes below which the day is a half day', 1440],
  ['minWorkingMinutes', 'Minimum working duration', 'worked minutes below which the day is flagged', 1440],
  ['missingClockoutReviewMinutes', 'Missing clock-out review time', 'minutes after the shift ends before a missing clock-out is flagged', 2880],
  ['absenceEvaluationMinutes', 'Absence evaluation time', 'minutes after the shift starts before no clock-in is judged an absence', 1440],
  ['correctionDeadlineDays', 'Correction deadline', 'days after a day within which a correction may be requested', 90]
];
const show = v => v === null || v === undefined ? 'Not configured' : v;

export default function Policy({ campus, ov, reload }) {
  const can = ov.capabilities.policyWrite;
  const versions = ov.policy.versions;
  const current = [...versions].filter(v => v.effectiveFrom <= today()).at(-1) ?? null;
  const [form, setForm] = useState(() => Object.fromEntries(FIELDS.map(([k]) => [k, current?.values?.[k] ?? ''])));
  const [from, setFrom] = useState(addDays(today(), 1));
  const [preview, setPreview] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [fields, setFields] = useState([]);
  const [busy, setBusy] = useState(false);
  const ready = FIELDS.every(([k]) => form[k] !== '' && Number(form[k]) >= 0) && from;
  const input = () => ({ campusId:campus.campusId, effectiveFrom:from, expectedVersionNo:ov.policy.latestVersionNo, ...Object.fromEntries(FIELDS.map(([k]) => [k, Number(form[k])])) });
  const edit = k => e => { setForm({ ...form, [k]:e.target.value }); setPreview(false); };

  async function publish() {
    setBusy(true); setError(''); setFields([]); setMsg('');
    try { await write('save_policy_version', input()); setMsg(`Published as version ${ov.policy.latestVersionNo + 1}, effective ${longDate(from)}. Earlier records keep the version they were calculated with. Recalculate from that date to apply it.`); setPreview(false); await reload(); }
    catch (e) { setError(e.status === 409 ? e.message + ' Review the current values below, then preview again.' : e.message); setFields(e.fields ?? []); if (e.status === 409) await reload(); }
    finally { setBusy(false); }
  }
  return (
    <section className={s.card} aria-labelledby="pol-h">
      <h2 id="pol-h">Attendance rules · नियम</h2>
      {versions.length === 0 && <p className={s.warn} role="note">Not configured. Until the institution publishes these rules, lateness, absence and missing clock-out are listed for review but not judged.</p>}
      {current?.synthetic && <p className={s.warn} role="note">These are invented example values for the demonstration, not school policy.</p>}
      <div className={s.tablewrap}><table><caption className={s.sr}>Current attendance rules</caption>
        <thead><tr><th scope="col">Rule</th><th scope="col">Current</th>{can && <th scope="col">Proposed</th>}<th scope="col">Meaning</th></tr></thead>
        <tbody>{FIELDS.map(([k, label, help, max]) => <tr key={k}><th scope="row">{label}</th><td>{show(current?.values?.[k])}{current?.values?.[k] != null ? ' ' + (k === 'correctionDeadlineDays' ? 'days' : 'min') : ''}</td>
          {can && <td><label className={s.sr} htmlFor={'p-' + k}>{label}, proposed</label><input id={'p-' + k} type="number" min="0" max={max} required value={form[k]} onChange={edit(k)} /></td>}<td className={s.muted}>{help}</td></tr>)}</tbody></table></div>
      {current && <p className={s.muted}>Version {current.versionNo}, effective {longDate(current.effectiveFrom)}.</p>}
      {can ? <>
        <label>New rules start on<input type="date" required min={addDays(today(), 0)} value={from} onChange={e => { setFrom(e.target.value); setPreview(false); }} /></label>
        <p className={s.warn} role="note">This is a material change. A second-person approval step does not exist yet: publishing takes effect on its own. Records already finalized keep their original rules.</p>
        {error && <div className={s.error} role="alert">{error}{fields.length > 0 && <ul>{fields.map(f => <li key={f}>{f.replace('$.', '')}</li>)}</ul>}</div>}
        {msg && <p className={s.ok} role="status">{msg}</p>}
        <div className={s.row}><button type="button" disabled={!ready || busy} onClick={() => setPreview(true)}>Preview changes</button>
          <button type="button" className={s.primary} disabled={!preview || busy} onClick={publish}>Publish rules</button></div>
        {preview && <div className={s.preview} role="region" aria-label="Preview of policy changes" aria-live="polite"><h3>What will change from {longDate(from)}</h3>
          <ul>{FIELDS.map(([k, label]) => { const was = current?.values?.[k], now = Number(form[k]); return <li key={k}>{label}: {show(was)} → <strong>{now}</strong>{was === now ? ' (no change)' : ''}</li>; })}</ul></div>}
      </> : <p className={s.muted}>You can view these rules. Only HR can publish a new version.</p>}
      <h3>Version history</h3>
      {versions.length === 0 ? <p className={s.empty}>None.</p> : <ol>{versions.map(v => <li key={v.id}>Version {v.versionNo} from {longDate(v.effectiveFrom)}{v.synthetic ? ' (synthetic example)' : ''}: grace {show(v.values.graceLateMinutes)}, early {show(v.values.earlyDepartureMinutes)}, half-day {show(v.values.halfDayThresholdMinutes)}, minimum {show(v.values.minWorkingMinutes)}</li>)}</ol>}
    </section>
  );
}
