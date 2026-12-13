import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { searchPublicKnowledge, PUBLIC_RECORDS } from '../lib/public/knowledge.js';

const { cases } = JSON.parse(readFileSync(new URL('./public-knowledge-cases.json', import.meta.url), 'utf8'));

test('F4C-02 regression set: every case retrieves, abstains, clarifies or refuses as specified', () => {
  const failures = [];
  for (const c of cases) {
    const out = searchPublicKnowledge(c.query, { category: c.category ?? null });
    const cats = out.matches.map((m) => m.category);
    const bad = [];
    if (out.status !== c.expect.status) bad.push(`status ${out.status}`);
    if (c.expect.first && cats[0] !== c.expect.first) bad.push(`first ${cats[0]}`);
    for (const k of c.expect.includes ?? []) if (!cats.includes(k)) bad.push(`missing ${k}`);
    if (c.expect.answerIncludes && !out.answer.toLowerCase().includes(c.expect.answerIncludes)) bad.push(`answer lacks "${c.expect.answerIncludes}"`);
    if (bad.length) failures.push(`${c.id}: ${bad.join('; ')}`);
  }
  assert.deepEqual(failures, []);
  assert.ok(cases.length >= 80, 'the regression set must stay broad');
});

test('answers are the source records verbatim (plus a fixed note), and non-answers carry no sources', () => {
  const known = new Set(PUBLIC_RECORDS.map((r) => r.answer));
  for (const c of cases) {
    const out = searchPublicKnowledge(c.query, { category: c.category ?? null });
    if (out.status === 'answered') {
      assert.ok(out.matches.length >= 1, c.id);
      const body = out.answer.split('\n\nNote: ')[0].split('\n\n');
      assert.deepEqual(body, out.matches.map((m) => m.answer), c.id);
      body.forEach((b) => assert.ok(known.has(b), c.id));
    } else {
      assert.deepEqual(out.matches, [], c.id);
    }
  }
});

test('unavailable facts and personal contacts never produce invented figures or numbers', () => {
  for (const q of ['What is the fee?', 'फीस कितनी है?', 'Principal phone number', 'How many seats?', 'Is there a scholarship?']) {
    const out = searchPublicKnowledge(q);
    assert.notEqual(out.status, 'answered', q);
    assert.doesNotMatch(out.answer, /\d{3,}|₹|rs\.?\s?\d/i, q);
  }
});

test('ordinary child and student questions are not treated as private-record requests', () => {
  for (const q of ['How do I enroll my child?', 'Can my student join the library?', 'My daughter wants to apply for admission']) {
    assert.notEqual(searchPublicKnowledge(q).status, 'boundary', q);
  }
});

test('empty, oversized and symbol-only input is handled without throwing', () => {
  assert.equal(searchPublicKnowledge('').status, 'clarification');
  assert.equal(searchPublicKnowledge('   ').status, 'clarification');
  assert.equal(searchPublicKnowledge('?!?!').status, 'clarification');
  assert.doesNotThrow(() => searchPublicKnowledge('admission '.repeat(400)));
});
