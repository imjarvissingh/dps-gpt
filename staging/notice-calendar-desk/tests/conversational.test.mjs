// F4C-04 / F4C-05: deterministic conversational regressions. No database, no network, no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { interpret } from '../lib/ops/ai-gateway.mjs';
import { parseRange, MAX_RANGE_DAYS } from '../lib/ops/rules.mjs';
import { indiaToday } from '../lib/ops/service.mjs';
import { actions, validate } from '../lib/ops/schema.mjs';

const { cases, today } = JSON.parse(readFileSync(new URL('./conversational-cases.json', import.meta.url), 'utf8'));

test('F4C-04/05 regression set (EN/HI/Hinglish, negation, "broken", day markers, date ranges)', async () => {
  const failures = [];
  for (const c of cases) {
    const r = await interpret(c.input, { today, provider: null });
    const action = r.unavailable || r.question ? null : r.action;
    const bad = [];
    if (action !== c.expect.action) bad.push(`action ${action}`);
    const n = (k) => r.input?.[k]?.length ?? 0;
    if (c.expect.completed !== undefined && n('completed') !== c.expect.completed) bad.push(`completed ${n('completed')}`);
    if (c.expect.completedAtLeast !== undefined && n('completed') < c.expect.completedAtLeast) bad.push(`completed ${n('completed')}`);
    if (c.expect.pending !== undefined && n('pending') !== c.expect.pending) bad.push(`pending ${n('pending')}`);
    if (c.expect.input && JSON.stringify(r.input) !== JSON.stringify(c.expect.input)) bad.push(`input ${JSON.stringify(r.input)}`);
    if (c.expect.questionIncludes && !String(r.question ?? '').toLowerCase().includes(c.expect.questionIncludes)) bad.push(`question ${JSON.stringify(r.question)}`);
    if (c.expect.notesInclude && !String(r.input?.notes ?? '').toLowerCase().includes(c.expect.notesInclude)) bad.push(`notes ${JSON.stringify(r.input?.notes)}`);
    if (bad.length) failures.push(`${c.id}: ${bad.join('; ')}`);
  }
  assert.deepEqual(failures, []);
});

test('nothing meaningful is silently discarded: every clause lands in completed, pending or notes', async () => {
  for (const msg of [
    'We sanitized the computer lab and checked fire extinguishers. The auditorium projector is still broken. Parents visited.',
    'प्रयोगशाला के उपकरण व्यवस्थित किए। छत की टंकी की सफाई बाकी है। मेहमान आए।'
  ]) {
    const r = await interpret(msg, { today, provider: null });
    assert.equal(r.action, 'draft_daily_report');
    const all = [...r.input.completed, ...r.input.pending, r.input.notes ?? ''].join(' ');
    for (const word of msg.split(/[\s.।]+/).filter((w) => w.length > 4)) assert.ok(all.includes(word), `lost "${word}"`);
  }
});

test('"last N days" is today-(N-1)..today across month, year and leap-day boundaries', () => {
  assert.deepEqual(parseRange('show summary for the last 7 days', '2026-03-03'), { from: '2026-02-25', to: '2026-03-03' });
  assert.deepEqual(parseRange('show summary for the last 7 days', '2027-01-03'), { from: '2026-12-28', to: '2027-01-03' });
  assert.deepEqual(parseRange('show summary for the last 7 days', '2028-03-01'), { from: '2028-02-24', to: '2028-03-01' });
  assert.deepEqual(parseRange('show summary for the last 1 days', '2026-12-12'), { from: '2026-12-12', to: '2026-12-12' });
  assert.deepEqual(parseRange(`last ${MAX_RANGE_DAYS} days`, '2026-12-12'), { from: '2026-11-12', to: '2026-12-12' });
  assert.ok(parseRange(`last ${MAX_RANGE_DAYS + 1} days`, '2026-12-12').question);
  assert.ok(parseRange('last 0 days', '2026-12-12').question);
  assert.equal(parseRange('show summary', '2026-12-12'), null, 'no period named: the server defaults to today');
});

test('this week starts on Monday and yesterday crosses month boundaries', () => {
  assert.deepEqual(parseRange('this week', '2026-12-07'), { from: '2026-12-07', to: '2026-12-07' }); // Monday
  assert.deepEqual(parseRange('this week', '2026-12-13'), { from: '2026-12-07', to: '2026-12-13' }); // Sunday
  assert.deepEqual(parseRange('this week', '2026-03-01'), { from: '2026-02-23', to: '2026-03-01' });
  assert.equal(parseRange('yesterday', '2026-03-01').from, '2026-02-28');
  assert.equal(parseRange('yesterday', '2027-01-01').from, '2026-12-31');
});

test('IST date rollover: the same instant is a different school day than UTC', () => {
  assert.equal(indiaToday(new Date('2026-12-11T18:29:59Z')), '2026-12-11'); // 23:59:59 IST
  assert.equal(indiaToday(new Date('2026-12-11T18:30:00Z')), '2026-12-12'); // 00:00:00 IST next day
  const late = indiaToday(new Date('2026-12-31T19:00:00Z'));
  assert.equal(late, '2027-01-01');
  assert.deepEqual(parseRange('last 7 days', late), { from: '2026-12-26', to: '2027-01-01' });
});

test('explicit ranges are validated: real dates, ordered, bounded, not in the future', () => {
  assert.deepEqual(parseRange('from 2026-12-01 to 2026-12-05', '2026-12-12'), { from: '2026-12-01', to: '2026-12-05' });
  assert.deepEqual(parseRange('from 01/12/2026 to 05/12/2026', '2026-12-12'), { from: '2026-12-01', to: '2026-12-05' });
  assert.match(parseRange('from 2026-12-10 to 2026-12-01', '2026-12-12').question, /before/);
  assert.match(parseRange('from 2026-01-01 to 2026-12-01', '2026-12-12').question, /31/);
  assert.match(parseRange('on 2026-02-30', '2026-12-12').question, /real calendar date/);
  assert.match(parseRange('on 2026-12-20', '2026-12-12').question, /future/);
});

test('ambiguous periods ask instead of silently using today', () => {
  for (const q of ['last week', 'last month', 'this month', 'previous 7 days', 'kal', 'कल']) {
    assert.ok(parseRange(`show summary for ${q}`, '2026-12-12')?.question, q);
  }
});

test('every range the parser emits passes the server-side action schema', async () => {
  for (const q of ['last 7 days', 'yesterday', 'this week', 'from 2026-12-01 to 2026-12-05', 'पिछले ७ दिनों']) {
    const r = await interpret(`Show operations summary for ${q}`, { today, provider: null });
    assert.equal(r.action, 'get_operations_summary', q);
    assert.deepEqual(validate(actions.get_operations_summary.input, r.input), [], q);
  }
});
