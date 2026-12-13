import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cell, monthCsv, monthRows, COLUMNS } from '../lib/att/csv.mjs';

const counts = { daysAssigned:26, daysCalculated:20, uncalculatedDays:6, present:18, absent:1, onLeave:1, onDuty:0, scheduledOff:0, pending:0, lateArrivals:2, earlyDepartures:0,
  halfDays:0, missingClockIn:0, missingClockOut:1, reviewRequired:2, pendingRequests:0, recordedMinutes:9000, scheduledMinutes:9400, additionalMinutes:30 };

test('CSV cells are escaped and neutralize spreadsheet formulas', () => {
  assert.equal(cell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  for (const s of ['=1+1', '+1', '-1', '@SUM(A1)', '\tx', '\rx']) assert.ok(cell(s).replace(/^"/, '').startsWith("'"), JSON.stringify(s));
  assert.equal(cell('a,b'), '"a,b"');
  assert.equal(cell('say "hi"'), '"say ""hi"""');
  assert.equal(cell('line\nbreak'), '"line\nbreak"');
  assert.equal(cell(-5), '-5', 'numbers are not text');
  assert.equal(cell(null), '');
});
test('columns are explicit and stable, and carry no evidence, location or photo field', () => {
  const names = COLUMNS.map(c => c[0]);
  assert.equal(names[0], 'data_mode');
  assert.equal(new Set(names).size, names.length);
  assert.ok(!names.some(n => /(^|_)(gps|latitude|longitude|photo|selfie|evidence|location|image)(_|$)/.test(n)));
  assert.deepEqual(names.slice(0, 5), ['data_mode', 'month', 'employee', 'status', 'revision']);
});
test('provisional months export the live counts; finalized months export the latest revision once per employee', () => {
  const live = { month:'2026-10-01', finalized:null, summaries:[], live:[{ employeeId:'a', employee:'=Evil', counts }] };
  const rows = monthRows(live);
  assert.equal(rows.length, 1); assert.equal(rows[0].status, 'provisional'); assert.equal(rows[0].unresolved, 2 + 0 + 6 + 0);
  const csv = monthCsv(live).replace('﻿', '');
  const [head, line] = csv.trim().split('\r\n');
  assert.equal(head.split(',').length, COLUMNS.length); assert.ok(line.startsWith("SYNTHETIC-DEMO,2026-10,'=Evil,provisional,0,26,"));
  const fin = { month:'2026-09-01', finalized:{ finalizedAt:'x' }, live:null, summaries:[
    { employeeId:'a', employee:'A', revision:1, kind:'finalized', counts, unresolvedCount:3 }, { employeeId:'a', employee:'A', revision:2, kind:'amended', counts:{ ...counts, present:19 }, unresolvedCount:2 } ] };
  const r = monthRows(fin);
  assert.equal(r.length, 1); assert.equal(r[0].revision, 2); assert.equal(r[0].status, 'amended'); assert.equal(r[0].counts.present, 19);
  assert.ok(monthCsv(fin).startsWith('﻿data_mode,'), 'UTF-8 byte-order mark so spreadsheet software reads Hindi names');
});
