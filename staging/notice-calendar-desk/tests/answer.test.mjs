import {test} from 'node:test';
import assert from 'node:assert/strict';
import {answerNotice} from '../lib/answer.mjs';
const now = new Date('2026-12-03T19:00:00Z'); // 00:30 December 4 in Sample City
const holiday={id:'sample',revision:1,category:'holiday',title:'Sample closure',body:'Sample only: school is closed.',start:'2026-12-05',end:'2026-12-05'};
test('tomorrow is calculated in India Standard Time',()=>{
  const r=answerNotice('Is school open tomorrow?', [holiday], now);
  assert.match(r.answer,/2026-12-05/);
  assert.match(r.answer,/Sample closure/);
  assert.deepEqual(r.sources,[{title:'Sample closure',url:'/?notice=sample&revision=1#notice-sample'}]);
});
test('today does not reuse the upcoming closure',()=>assert.match(answerNotice('Is school open today?',[holiday],now).answer,/don’t have a confirmed notice for 2026-12-04/));
test('Hindi closure question matches an approved notice',()=>assert.match(answerNotice('कल स्कूल बंद है?', [holiday],now).answer,/Sample closure/));
test('unclear or multiple date queries request one exact date',()=>{
  for(const q of ['Is school open Friday?', 'School holiday on 2026-02-30?', 'School open today and tomorrow?', 'School timing on 5 Dec?']) assert.match(answerNotice(q,[holiday],now).answer,/YYYY-MM-DD/);
});
test('unpublished or unconfirmed content cannot be invented by retrieval',()=>{
  assert.match(answerNotice('School timings?',[],now).answer,/doesn’t mean school is open or closed/);
  assert.match(answerNotice('What are the lunch options?',[],now).answer,/I can check approved/);
});
test('a date within a notice range returns its official source',()=>{
  const r=answerNotice('What is the timing on 2026-12-05?', [{
    ...holiday,category:'timing',start:'2026-12-03',end:'2026-12-06',sourceUrl:'https://example.org/contact-us'
  }],now);
  assert.equal(r.sources[0].url,'https://example.org/contact-us');
});
test('conflicting notices are shown together rather than resolved by guessing',()=>{
  assert.match(answerNotice('Is school open tomorrow?',[holiday,{...holiday,id:'other',title:'Different schedule'}],now).answer,/If the notices differ/);
});
test('unsupported dates and ranges never silently use today',()=>{
  const today = {...holiday,start:'2026-12-04',end:'2026-12-04'};
  for (const question of ['Is school open Dec 5?', 'School timings on 5 December 2026?',
    'School timing on 2026/12/05?', 'School timings in 2 days?', 'Any upcoming holidays?',
    'School timing on 2026-12-5?', 'School timings the day after tomorrow?']) {
    const result = answerNotice(question,[today,holiday],now);
    assert.match(result.answer,/YYYY-MM-DD/,question);
    assert.equal(result.sources[0].title,'Sample School school office');
  }
});
test('the day changes at midnight in Kolkata',()=>{
  const current = {...holiday,start:'2026-12-04',end:'2026-12-04'};
  const question = 'Is school open today?';
  assert.match(answerNotice(question,[current],new Date('2026-12-04T18:29:59Z')).answer,/Sample closure/);
  assert.match(answerNotice(question,[current],new Date('2026-12-04T18:30:00Z')).answer,/don’t have a confirmed notice for 2026-12-05/);
});
